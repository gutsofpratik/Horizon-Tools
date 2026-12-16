#!/usr/bin/env node
import { mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { decide, pendingApprovals } from './approval.mjs';
import { HorizonHarness } from './harness.mjs';
import { createServerFactory, serveHttp, serveStdio } from './server.mjs';

function list(value) {
  return value?.split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean);
}

async function main() {
  const [mode = 'stdio', id] = process.argv.slice(2);
  const env = process.env;
  const state = resolve(env.HORIZON_MCP_STATE_DIR ?? join(homedir(), '.horizon-tools'));
  const approvalDirectory = join(state, 'approvals');
  if (mode === '--help') {
    console.log('horizon-tools [stdio | http | approvals | approve <id> | deny <id>]');
    return;
  }
  if (mode === 'approvals') {
    console.log(JSON.stringify(await pendingApprovals(approvalDirectory), null, 2));
    return;
  }
  if (mode === 'approve' || mode === 'deny') {
    await decide(approvalDirectory, id ?? '', mode === 'approve');
    return;
  }
  if (mode !== 'stdio' && mode !== 'http') throw new Error('Use horizon-tools --help for supported commands');
  if (!env.HORIZON_MCP_WORKSPACE) throw new Error('Set HORIZON_MCP_WORKSPACE to the repository directory');
  const workspace = await realpath(env.HORIZON_MCP_WORKSPACE);
  await mkdir(state, { recursive: true, mode: 0o700 });
  if (!!env.HORIZON_MCP_MODEL_URL !== !!env.HORIZON_MCP_MODEL) {
    throw new Error('Set the model URL and model ID together');
  }
  const http = {
    host: env.HORIZON_MCP_HOST ?? '127.0.0.1',
    port: Number(env.HORIZON_MCP_PORT ?? 8787),
    token: env.HORIZON_MCP_TOKEN,
    allowedHosts: list(env.HORIZON_MCP_ALLOWED_HOSTS),
    allowedOrigins: list(env.HORIZON_MCP_ALLOWED_ORIGINS),
  };
  if (mode === 'http' && (!Number.isInteger(http.port) || http.port < 1 || http.port > 65535)) {
    throw new Error('HORIZON_MCP_PORT must be an integer from 1 to 65535');
  }
  const harness = new HorizonHarness({
    binary: env.HORIZON_HARNESS_BIN ?? 'horizon-harness',
    state, workspace, approvalDirectory,
    modelUrl: env.HORIZON_MCP_MODEL_URL, model: env.HORIZON_MCP_MODEL,
    toolConfig: env.HORIZON_MCP_TOOL_CONFIG, lspConfig: env.HORIZON_MCP_LSP_CONFIG,
  });
  let server;
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await server?.close();
    await harness.close();
  };
  try {
    const factory = await createServerFactory(harness, env.HORIZON_MCP_TOOLS);
    if (mode === 'http') {
      server = await serveHttp(factory, http);
      process.stderr.write(`Horizon MCP is listening on ${http.host}:${http.port}/mcp\n`);
    } else {
      server = await serveStdio(factory);
      process.stdin.once('end', () => { void close(); });
    }
    process.once('SIGINT', () => { void close(); });
    process.once('SIGTERM', () => { void close(); });
  } catch (error) {
    await close();
    throw error;
  }
}

main().catch(error => {
  process.stderr.write(`horizon-tools: ${error.message}\n`);
  process.exitCode = 1;
});
