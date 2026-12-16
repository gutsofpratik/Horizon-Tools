import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const defaultTools = 'read,search,inspect,discover,dependency_graph,repo_map,impact_analysis,git_status,git_diff,git_history';
const digest = value => createHash('sha256').update(value).digest();
const names = value => value.split(',').map(name => name.trim()).filter(Boolean);

export async function createServerFactory(harness, configured = defaultTools) {
  const catalog = await harness.schemas();
  const allowed = new Set(configured === 'all' ? catalog.map(tool => tool.name) : names(configured));
  const definitions = catalog.filter(tool => allowed.has(tool.name));
  if (!allowed.size || definitions.length !== allowed.size) {
    throw new Error('HORIZON_MCP_TOOLS must contain Horizon tool names or all');
  }
  const discover = definitions.find(tool => tool.name === 'discover');
  if (discover) discover.description = 'List enabled optional Horizon tools by name, category, or purpose.';

  return () => {
    const server = new Server({ name: 'horizon-tools', version: '0.1.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: definitions }));
    server.setRequestHandler(CallToolRequestSchema, async (request, context) => {
      try {
        const { name, arguments: args = {} } = request.params;
        if (!allowed.has(name)) throw new Error('This Horizon tool is disabled by the host operator');
        if (name === 'discover' && args.activate?.length) throw new Error('The host operator controls tool availability');
        const output = await harness.invoke(name, args, context.signal);
        if (name === 'discover' && Array.isArray(output.result?.available)) {
          output.result.available = output.result.available.filter(tool => allowed.has(tool.name));
          output.result.active = output.result.available.map(tool => tool.name);
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(output) }],
          structuredContent: output,
          isError: !output.success,
        };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message }] };
      }
    });
    return server;
  };
}

export async function serveStdio(factory) {
  const server = factory();
  await server.connect(new StdioServerTransport());
  return server;
}

function respond(response, status, message, extra = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json', ...extra });
  response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }));
}

export async function serveHttp(factory, config) {
  if (!config.token || config.token.length < 32) throw new Error('HTTP requires a host bearer token of at least 32 characters');
  const token = digest(config.token);
  const allowedHosts = new Set(config.allowedHosts?.length ? config.allowedHosts : ['localhost', '127.0.0.1', '[::1]']);
  const allowedOrigins = new Set(config.allowedOrigins ?? []);
  const http = createServer(async (request, response) => {
    let host;
    try {
      host = new URL('http://' + request.headers.host).hostname;
    } catch {
      respond(response, 403, 'Invalid Host');
      return;
    }
    if (!allowedHosts.has(host) || (request.headers.origin && !allowedOrigins.has(request.headers.origin))) {
      respond(response, 403, 'Host or Origin is not allowed');
      return;
    }
    if (request.url?.split('?')[0] !== '/mcp') {
      respond(response, 404, 'MCP endpoint is /mcp');
      return;
    }
    const auth = request.headers.authorization;
    if (!auth?.startsWith('Bearer ') || !timingSafeEqual(token, digest(auth.slice(7)))) {
      respond(response, 401, 'Horizon bearer token required', { 'WWW-Authenticate': 'Bearer realm="Horizon Tools"' });
      return;
    }
    const server = factory();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.on('close', () => { void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(request, response);
    } catch {
      if (!response.headersSent) respond(response, 500, 'Horizon MCP request failed');
      else if (!response.writableEnded) response.end();
    }
  });
  http.requestTimeout = 20_000;
  await new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(config.port, config.host, resolve);
  });
  return http;
}
