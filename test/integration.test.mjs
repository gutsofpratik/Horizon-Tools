import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { HorizonHarness } from '../src/harness.mjs';
import { createServerFactory, serveHttp } from '../src/server.mjs';
import { decide, pendingApprovals } from '../src/approval.mjs';

const binary = process.env.HORIZON_TEST_HARNESS;

test('HTTP requires credentials and exposes only the configured Horizon tools', { skip: !binary }, async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'horizon-mcp-'));
  const workspace = join(fixture, 'workspace');
  const state = join(fixture, 'state');
  const approvalDirectory = join(state, 'approvals');
  await mkdir(workspace);
  await writeFile(join(workspace, 'example.txt'), 'Horizon fixture\n');
  await writeFile(join(fixture, 'outside.txt'), 'outside workspace');
  const harness = new HorizonHarness({ workspace, state, approvalDirectory, binary });
  let http;
  let client;
  try {
    const catalog = await harness.schemas();
    assert.equal(catalog.length, 48);
    const factory = await createServerFactory(harness, 'read,write,exec,discover');
    const token = 'local-integration-test-token-123456789';
    http = await serveHttp(factory, { token, host: '127.0.0.1', port: 0 });
    const endpoint = new URL(`http://127.0.0.1:${http.address().port}/mcp`);
    assert.equal((await fetch(endpoint)).status, 401);
    assert.equal((await fetch(endpoint, {
      headers: { Authorization: 'Bearer ' + token, Origin: 'https://untrusted.example' },
    })).status, 403);
    client = new Client({ name: 'horizon-integration-test', version: '0.1.0' });
    await client.connect(new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), ['discover', 'exec', 'read', 'write']);

    const value = await client.callTool({ name: 'read', arguments: { path: 'example.txt' } });
    assert.equal(value.isError, false);
    assert.match(value.content[0].text, /Horizon fixture/);
    const denied = await client.callTool({ name: 'read', arguments: { path: '../outside.txt' } });
    assert.equal(denied.isError, true);
    const disabled = await client.callTool({ name: 'git_status', arguments: {} });
    assert.equal(disabled.isError, true);
    const written = await client.callTool({ name: 'write', arguments: { path: 'new.txt', content: 'new file' } });
    assert.equal(written.isError, false);
    assert.equal(await readFile(join(workspace, 'new.txt'), 'utf8'), 'new file');

    const command = client.callTool({
      name: 'exec',
      arguments: { executable: process.execPath, args: ['-e', 'console.log("approved fixture")'] },
    });
    let approval;
    for (let attempt = 0; attempt < 100 && !approval; attempt++) {
      [approval] = await pendingApprovals(approvalDirectory);
      if (!approval) await delay(100);
    }
    assert.equal(approval?.command.args[1], 'console.log("approved fixture")');
    await decide(approvalDirectory, approval.id, true);
    const executed = await command;
    assert.equal(executed.isError, false);
    assert.match(executed.structuredContent.result.output, /approved fixture/);
  } finally {
    await client?.close();
    if (http) {
      http.closeAllConnections();
      await new Promise(resolve => http.close(resolve));
    }
    await harness.close();
    await rm(fixture, { force: true, recursive: true });
  }
});

test('stdio advertises the host-selected Horizon tools to an MCP client', { skip: !binary }, async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'horizon-stdio-'));
  const workspace = join(fixture, 'workspace');
  await mkdir(workspace);
  await writeFile(join(workspace, 'example.txt'), 'stdio');
  const client = new Client({ name: 'horizon-stdio-test', version: '0.1.0' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), 'stdio'],
      env: {
        ...process.env,
        HORIZON_HARNESS_BIN: binary,
        HORIZON_MCP_WORKSPACE: workspace,
        HORIZON_MCP_STATE_DIR: join(fixture, 'state'),
        HORIZON_MCP_TOOLS: 'read',
      },
    }));
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['read']);
    const response = await client.callTool({ name: 'read', arguments: { path: 'example.txt' } });
    assert.match(response.content[0].text, /stdio/);
  } finally {
    await client.close();
    await rm(fixture, { force: true, recursive: true });
  }
});
