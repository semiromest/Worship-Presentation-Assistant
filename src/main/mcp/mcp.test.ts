import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import type { McpStatus, McpToolRequest } from '../../shared/mcp';
import { McpService, type McpServiceOptions } from './mcpService';
import { bridgeCommand, writeBridgeFiles } from './bridgeFiles';
import { MCP_TOOLS } from './toolDefinitions';

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function setup(t: TestContext, overrides: Partial<McpServiceOptions> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpa-mcp-'));
  const requests: McpToolRequest[] = [];
  const statuses: McpStatus[] = [];
  const options: McpServiceOptions = {
    settingsFile: path.join(dir, 'mcp-settings.json'),
    port: await freePort(),
    version: '1.0.0',
    sendToControl: (request) => {
      requests.push(request);
      setImmediate(() => service.respond(request.id, { ok: true, data: { tool: request.tool } }));
      return true;
    },
    isLive: () => false,
    onStatus: (status) => statuses.push(status),
    ...overrides,
  };
  const service: McpService = new McpService(options);
  t.after(async () => {
    await service.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, options, requests, service, statuses };
}

interface Answer { status: number; body: any }

function call(port: number, message: unknown, extra: { headers?: http.OutgoingHttpHeaders; method?: string; path?: string } = {}) {
  return new Promise<Answer>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: extra.path ?? '/mcp',
        method: extra.method ?? 'POST',
        agent: false,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...extra.headers },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null }));
      }
    );
    req.on('error', reject);
    req.end(typeof message === 'string' ? message : message === undefined ? undefined : JSON.stringify(message));
  });
}

const rpc = (method: string, params: object = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params });
const toolCall = (name: string, args: object = {}) => rpc('tools/call', { name, arguments: args });

test('it is off by default, listens only while on, and remembers the choice', async (t) => {
  const { service, options } = await setup(t);
  assert.equal((await service.init()).running, false);
  await assert.rejects(call(options.port, rpc('ping')), { code: 'ECONNREFUSED' });

  assert.equal((await service.setEnabled(true)).running, true);
  assert.equal((await call(options.port, rpc('ping'))).status, 200);
  assert.equal(new McpService(options).status().enabled, true, 'still on after a restart');

  assert.equal((await service.setEnabled(false)).running, false);
  await assert.rejects(call(options.port, rpc('ping')), { code: 'ECONNREFUSED' });
  assert.equal(new McpService(options).status().enabled, false);
});

test('quick toggles end in the last chosen state', async (t) => {
  const { service } = await setup(t);
  await Promise.all([service.setEnabled(true), service.setEnabled(false), service.setEnabled(true)]);
  assert.equal(service.status().running, true);
  await Promise.all([service.setEnabled(false), service.setEnabled(true), service.setEnabled(false)]);
  assert.equal(service.status().running, false);
});

test('a port used by another program is reported and can be retried', async (t) => {
  const { service, options } = await setup(t);
  const other = net.createServer();
  await new Promise<void>((resolve) => other.listen(options.port, '127.0.0.1', resolve));
  const status = await service.setEnabled(true);
  assert.deepEqual([status.enabled, status.running, status.error], [true, false, 'port-in-use']);

  await new Promise((resolve) => other.close(resolve));
  const retried = await service.setEnabled(true);
  assert.deepEqual([retried.running, retried.error], [true, undefined]);
});

test('web pages, other hosts and unexpected requests are refused without reaching the app', async (t) => {
  const { service, options, requests } = await setup(t);
  await service.setEnabled(true);
  const message = toolCall('get_presentation');
  const status = async (extra: Parameters<typeof call>[2], body: unknown = message) => (await call(options.port, body, extra)).status;

  assert.equal(await status({ headers: { Origin: 'https://example.com' } }), 403);
  assert.equal(await status({ headers: { Origin: 'null' } }), 403);
  assert.equal(await status({ headers: { Origin: `http://127.0.0.1:${options.port}` } }), 403);
  assert.equal(await status({ headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403);
  assert.equal(await status({ headers: { Host: `attacker.example:${options.port}` } }), 403);
  assert.equal(await status({ headers: { Host: '127.0.0.1' } }), 403);
  assert.equal(await status({ headers: { 'Content-Type': 'text/plain' } }), 415);
  assert.equal(await status({ path: '/' }), 404);
  assert.equal(await status({ method: 'GET' }, undefined), 405);
  assert.equal(await status({ method: 'OPTIONS' }, undefined), 405);
  assert.equal(await status({ headers: { 'MCP-Protocol-Version': '1999-01-01' } }), 400);
  assert.equal(await status({}, '{'), 400);
  assert.equal(await status({}, [message]), 400);
  // A declared size is refused at once; a chunked body is refused when it grows past the limit.
  assert.equal(await status({ headers: { 'Content-Length': 300 * 1024 } }, 'x'.repeat(300 * 1024)).catch(() => 413), 413);
  assert.equal(await status({ headers: { 'Transfer-Encoding': 'chunked' } }, 'x'.repeat(300 * 1024)).catch(() => 413), 413);
  assert.equal(requests.length, 0);
  assert.equal((await call(options.port, rpc('ping'))).status, 200, 'still works afterwards');
});

test('a client can connect, list the tools and call them', async (t) => {
  const { service, options, requests } = await setup(t);
  await service.setEnabled(true);
  const hello = await call(options.port, rpc('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-client', version: '1' },
  }));
  assert.equal(hello.body.result.protocolVersion, '2025-06-18');
  assert.equal(service.status().lastClient, 'test-client');
  assert.equal((await call(options.port, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);

  const { tools } = (await call(options.port, rpc('tools/list'))).body.result;
  assert.deepEqual(
    tools.map((tool: { name: string }) => tool.name),
    ['get_presentation', 'search_songs', 'get_scripture', 'list_templates', 'add_to_presentation']
  );

  const result = (await call(options.port, toolCall('search_songs', { query: 'Umudumu Rabbe' }))).body.result;
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content[0].text), { tool: 'search_songs' });
  assert.deepEqual(requests[0].args, { query: 'Umudumu Rabbe' });

  assert.equal((await call(options.port, toolCall('go_live'))).body.error.code, -32602);
  assert.equal((await call(options.port, rpc('resources/list'))).body.error.code, -32601);
  assert.equal(requests.length, 1);
});

test('nothing is added while something is live, but reading still works', async (t) => {
  const { service, options, requests } = await setup(t, { isLive: () => true });
  await service.setEnabled(true);
  const add = (await call(options.port, toolCall('add_to_presentation', { items: [] }))).body.result;
  assert.equal(add.isError, true);
  assert.match(add.content[0].text, /live/);
  assert.equal(requests.length, 0);
  assert.equal((await call(options.port, toolCall('get_presentation'))).body.result.isError, false);
});

test('a closed window, a silent window and turning it off all give a clear answer', async (t) => {
  const closed = await setup(t, { sendToControl: () => false });
  await closed.service.setEnabled(true);
  assert.match((await call(closed.options.port, toolCall('get_presentation'))).body.result.content[0].text, /window is closed/);

  let sent: McpToolRequest | undefined;
  const silent = await setup(t, { timeoutMs: 1100, sendToControl: (request) => ((sent = request), true) });
  await silent.service.setEnabled(true);
  const started = Date.now();
  const answer = await call(silent.options.port, toolCall('add_to_presentation'));
  assert.match(answer.body.result.content[0].text, /did not answer in time/);
  assert.ok(sent && sent.deadline < started + 1000, 'the window must stop before the client is told it timed out');
  silent.service.respond(sent.id, { ok: true, data: {} }); // a late answer is ignored

  let arrived = () => {};
  const received = new Promise<void>((resolve) => (arrived = resolve));
  const stopping = await setup(t, { sendToControl: () => (arrived(), true) });
  await stopping.service.setEnabled(true);
  const pending = call(stopping.options.port, toolCall('get_presentation')).catch(() => null);
  await received;
  assert.equal((await stopping.service.setEnabled(false)).running, false);
  await pending;
});

const script = (name: string) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const perl = spawnSync('perl', ['-MHTTP::Tiny', '-MJSON::PP', '-e', '1']).status === 0 ? 'perl' : null;

/** The bridges Claude Desktop starts: PowerShell on Windows, Perl on macOS. */
const bridges = [
  { name: 'PowerShell', platform: 'win32' as const, available: process.platform === 'win32' },
  // Runs wherever Perl exists, so the macOS script is also checked on Windows.
  { name: 'Perl', platform: 'darwin' as const, available: perl !== null, command: perl ?? undefined },
];

for (const bridge of bridges) {
  test(`the ${bridge.name} bridge works before and after the app is opened`, { skip: !bridge.available }, async (t) => {
    const { service, options, dir, requests } = await setup(t);
    const bridgeDir = path.join(dir, 'app data');
    const scripts = { powershell: script('bridge.ps1'), perl: script('bridge.pl') };
    writeBridgeFiles(bridgeDir, bridge.platform, scripts, service.status().url, '1.0.0');
    const start = bridgeCommand(bridgeDir, bridge.platform, process.env);
    assert.ok(start);

    // Git's Perl on Windows only understands forward slashes.
    const startArgs = bridge.platform === 'darwin' ? start.args.map((arg) => arg.split(path.sep).join('/')) : start.args;
    const child = spawn(bridge.command ?? start.command, startArgs, {
      stdio: 'pipe',
      // Local requests must never go through a proxy.
      env: { ...process.env, http_proxy: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1' },
    });
    const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
    t.after(async () => { child.kill(); await exited; });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const sendLine = (line: string) => child.stdin.write(`${line}\n`);
    const read = async () => JSON.parse(String((await lines.next()).value));
    const ask = (message: object) => (sendLine(JSON.stringify(message)), read());

    const params = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } };
    const hello = await ask({ ...rpc('initialize', params), id: 0 });
    assert.equal(hello.id, 0);
    assert.equal(hello.result.protocolVersion, '2025-06-18');
    assert.equal(hello.result.serverInfo.name, 'worship-presentation');
    assert.ok(hello.result.instructions.includes('add_to_presentation'));
    sendLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    sendLine('');

    const { tools } = (await ask({ ...rpc('tools/list'), id: 'text "id"' })).result;
    assert.deepEqual(tools, JSON.parse(JSON.stringify(MCP_TOOLS)), 'the tool list arrives unchanged');
    assert.equal((await ask({ ...rpc('ping'), id: 'text "id"' })).id, 'text "id"');
    assert.equal((await ask(rpc('resources/list'))).error.code, -32601);
    sendLine('{');
    assert.equal((await read()).error.code, -32700);

    const offline = (await ask(toolCall('get_presentation'))).result;
    assert.equal(offline.isError, true);
    assert.match(offline.content[0].text, /open the app/);

    await service.setEnabled(true);
    const args = { items: [{ type: 'text', text: 'Işık, şükür, 찬양, نور 🎵' }] };
    const online = await ask({ ...toolCall('add_to_presentation', args), id: 7 });
    assert.deepEqual([online.id, online.result.isError], [7, false]);
    assert.deepEqual(requests[0].args, args, 'every character arrives unchanged');
    assert.equal((await ask(rpc('initialize', params))).result.protocolVersion, '2025-06-18');
    await ask(rpc('ping'));
    assert.equal(service.status().lastClient, 'claude-ai');

    // A connection that drops midway must not be reported as "not open": the slides may be there.
    await service.setEnabled(false);
    const dropping = net.createServer((socket) => socket.once('data', () => socket.destroy()));
    await new Promise<void>((resolve) => dropping.listen(options.port, '127.0.0.1', resolve));
    const dropped = (await ask(toolCall('add_to_presentation'))).result;
    await new Promise((resolve) => dropping.close(resolve));
    assert.match(dropped.content[0].text, /connection to the app was lost/);

    child.stdin.end();
    assert.equal(await exited, 0, 'it ends with Claude Desktop');
    assert.equal(stderr, '');
  });
}
