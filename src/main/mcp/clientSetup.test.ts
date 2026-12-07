import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClientSetup, type ClientSetupOptions } from './clientSetup';
import { findCli, openInTerminal, runCli } from './clientCli';
import {
  addCodexEntry,
  addDesktopEntry,
  claudeCodeUrl,
  ConfigError,
  hasCodexEntry,
  hasDesktopEntry,
  removeCodexEntry,
  removeDesktopEntry,
} from './clientConfig';

const URL_ = 'http://127.0.0.1:47821/mcp';
const ENTRY = { command: 'bridge', args: ['one', 'two words'] };
const CODEX = `[mcp_servers.worship-presentation]\nurl = "${URL_}"\n`;

// ─── Settings text ──────────────────────────────────────────────────────────

test('Claude Desktop settings: only our entry is added and removed', () => {
  const before = { theme: 'dark', mcpServers: { other: { command: 'x', env: { KEY: 'kept' } } } };
  const added = addDesktopEntry(`\uFEFF${JSON.stringify(before)}`, ENTRY);
  assert.ok(added);
  assert.deepEqual(JSON.parse(added), { ...before, mcpServers: { ...before.mcpServers, 'worship-presentation': ENTRY } });
  assert.equal(hasDesktopEntry(added, ENTRY), true);
  assert.equal(addDesktopEntry(added, ENTRY), null, 'already connected: no change');

  const removed = removeDesktopEntry(added);
  assert.ok(removed);
  assert.deepEqual(JSON.parse(removed), before);
  assert.equal(removeDesktopEntry(removed), null);
});

test('Claude Desktop settings: empty files work, an old path is replaced, unclear files are refused', () => {
  assert.equal(hasDesktopEntry(addDesktopEntry('', ENTRY) ?? '', ENTRY), true);
  const old = addDesktopEntry('{}', { command: 'old', args: [] }) ?? '';
  assert.equal(hasDesktopEntry(old, ENTRY), false);
  assert.equal(hasDesktopEntry(addDesktopEntry(old, ENTRY) ?? '', ENTRY), true);
  for (const text of ['{ "a": 1, }', '[]', '"text"', '{"mcpServers":[]}', '{"mcpServers":"x"}']) {
    assert.throws(() => addDesktopEntry(text, ENTRY), ConfigError, text);
  }
});

test('Claude Code settings are only read', () => {
  const settings = (entry: unknown) => JSON.stringify({ mcpServers: { 'worship-presentation': entry } });
  assert.equal(claudeCodeUrl(settings({ type: 'http', url: URL_ })), URL_);
  assert.equal(claudeCodeUrl(settings({ command: 'x' })), '', 'same name, but something else');
  assert.equal(claudeCodeUrl('{}'), null);
  assert.equal(claudeCodeUrl('not json'), null);
});

test('Codex settings: everything else stays exactly the same', () => {
  const before = '# my notes\r\nmodel = "x"\r\n\r\n[mcp_servers.other]\r\ncommand = "y"\r\n';
  const added = addCodexEntry(before, URL_) ?? '';
  assert.ok(added.startsWith(before));
  assert.ok(!/[^\r]\n/.test(added), 'line endings are kept');
  assert.equal(hasCodexEntry(added, URL_), true);
  assert.equal(addCodexEntry(added, URL_), null);
  assert.equal(removeCodexEntry(added)?.trimEnd(), before.trimEnd());

  assert.equal(addCodexEntry('', URL_), CODEX);
  assert.equal(addCodexEntry('model = "x"', URL_), `model = "x"\n\n${CODEX}`);
  assert.equal(removeCodexEntry(before), null);
});

test('Codex settings: an old address is updated and a disabled entry is turned on', () => {
  const old = '[mcp_servers."worship-presentation"] # ours\nurl = "http://127.0.0.1:1/mcp"\nenabled = false\n\n[profiles.a]\nurl = "keep"\nenabled = false\n';
  assert.equal(hasCodexEntry(old, URL_), false);
  assert.equal(
    addCodexEntry(old, URL_),
    `[mcp_servers."worship-presentation"] # ours\nurl = "${URL_}"\nenabled = true\n\n[profiles.a]\nurl = "keep"\nenabled = false\n`
  );
});

test('Codex settings: removing also removes our sub-tables and nothing after them', () => {
  const text = `a = 1\n\n${CODEX}\n[mcp_servers.worship-presentation.tools.get_presentation]\napproval_mode = "approve"\n\n[mcp_servers.worship-presentation-2]\nurl = "other"\n`;
  assert.equal(removeCodexEntry(text), 'a = 1\n\n[mcp_servers.worship-presentation-2]\nurl = "other"\n');
});

test('Codex settings: layouts that cannot be edited safely are refused', () => {
  for (const text of [
    'mcp_servers = { a = { url = "x" } }\n',
    'mcp_servers.worship-presentation.url = "x"\n',
    '["mcp_servers"]\n',
    '[mcp_servers]\nworship-presentation = { url = "x" }\n',
    '[mcp_servers]\nworship-presentation.url = "x"\n',
    `${CODEX}${CODEX}`,
    '[mcp_servers.worship-presentation]\ncommand = "someone-elses"\n',
    '[mcp_servers.worship-presentation.tools.x]\na = 1\n',
    `note = """\n${CODEX}"""\n`,
  ]) {
    assert.throws(() => addCodexEntry(text, URL_), ConfigError, text);
  }
  // Unrelated multi-line strings are fine.
  assert.ok(addCodexEntry('note = """\nhello\n"""\n', URL_));
});

// ─── Whole setup, in a temporary home folder ────────────────────────────────

function setup(t: TestContext, overrides: Partial<ClientSetupOptions> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wpa-mcp-setup ışık-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const roaming = path.join(home, 'AppData', 'Roaming');
  const local = path.join(home, 'AppData', 'Local');
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const calls: string[] = [];
  const codeFile = path.join(home, '.claude.json');
  const options: ClientSetupOptions = {
    platform: 'win32',
    env: { APPDATA: roaming, LOCALAPPDATA: local, PATH: '', SystemRoot: 'C:\\Windows' },
    home,
    url: URL_,
    version: '1.0.0',
    bridgeDir: path.join(home, 'app data', 'mcp-bridge'),
    scripts: { powershell: '# ps', perl: '# pl' },
    // Stands in for the real claude and codex commands.
    run: async (_cli, args) => {
      calls.push(args.join(' '));
      const servers = JSON.parse(fs.existsSync(codeFile) ? fs.readFileSync(codeFile, 'utf8') : '{"mcpServers":{}}').mcpServers;
      if (args[1] === 'add') servers[args[6]] = { type: 'http', url: args[7] };
      if (args[1] === 'remove') delete servers[args[4]];
      if (args[0] === 'mcp') fs.writeFileSync(codeFile, JSON.stringify({ mcpServers: servers }));
      return { ok: true, stdout: '{ "loggedIn": false, "email": "someone@example.com" }' };
    },
    openTerminal: async (_cli, args) => (calls.push(`terminal: ${args.join(' ')}`), true),
    ...overrides,
  };
  const client = new ClientSetup(options);
  const state = async (id: string) => (await client.list()).find((item) => item.id === id)!;
  return { home, roaming, local, bin, calls, options, client, state, codeFile };
}

test('nothing installed: nothing is found, written or run', async (t) => {
  const { client, calls, home } = setup(t);
  assert.deepEqual((await client.list()).map((item) => [item.installed, item.connected]), [[false, false], [false, false], [false, false]]);
  for (const id of ['claude-desktop', 'claude-code', 'codex'] as const) {
    assert.deepEqual(await client.connect(id), { ok: false, error: 'not-found' });
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(fs.readdirSync(home), ['.local']);
});

test('Claude Desktop: standard and Microsoft Store settings are both connected, with a backup', async (t) => {
  const { client, state, roaming, local, options } = setup(t);
  const folders = [path.join(roaming, 'Claude'), path.join(local, 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude')];
  for (const folder of folders) fs.mkdirSync(folder, { recursive: true });
  const files = folders.map((folder) => path.join(folder, 'claude_desktop_config.json'));
  const original = '{"mcpServers":{"other":{"command":"x"}}}';
  fs.writeFileSync(files[0], original);

  assert.equal((await state('claude-desktop')).connected, false);
  assert.deepEqual(await client.connect('claude-desktop'), { ok: true });
  assert.equal((await state('claude-desktop')).connected, true);
  for (const file of files) {
    const entry = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers['worship-presentation'];
    assert.match(entry.command, /powershell\.exe$/);
    assert.equal(entry.args.at(-1), path.join(options.bridgeDir, 'bridge.ps1'));
    assert.ok(fs.existsSync(entry.args.at(-1)));
  }
  assert.equal(fs.readFileSync(`${files[0]}.wpa-backup`, 'utf8'), original);
  assert.deepEqual(fs.readdirSync(folders[0]).filter((name) => name.endsWith('.tmp')), []);

  fs.writeFileSync(path.join(options.bridgeDir, 'tools.json'), 'old');
  client.refreshBridge();
  assert.equal(JSON.parse(fs.readFileSync(path.join(options.bridgeDir, 'tools.json'), 'utf8')).tools.length, 5);

  assert.deepEqual(await client.disconnect('claude-desktop'), { ok: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(files[0], 'utf8')), JSON.parse(original));
  assert.equal(fs.existsSync(options.bridgeDir), false);
  client.refreshBridge();
  assert.equal(fs.existsSync(options.bridgeDir), false, 'not recreated after it was removed');
});

test('Claude Desktop: one unreadable settings file means no file is changed', async (t) => {
  const { client, state, roaming, local, options } = setup(t);
  const good = path.join(roaming, 'Claude', 'claude_desktop_config.json');
  const broken = path.join(local, 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json');
  for (const [file, text] of [[good, '{}'], [broken, '{ broken']]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  assert.deepEqual(await client.connect('claude-desktop'), { ok: false, error: 'config-unreadable' });
  assert.equal(fs.readFileSync(good, 'utf8'), '{}');
  assert.equal(fs.readFileSync(broken, 'utf8'), '{ broken');
  assert.equal(fs.existsSync(options.bridgeDir), false);
  assert.equal((await state('claude-desktop')).connected, false);
});

test('Claude Code: uses its own command, replaces an old address and asks for sign-in', async (t) => {
  const { client, state, bin, calls, codeFile } = setup(t);
  fs.writeFileSync(path.join(bin, 'claude.exe'), '');
  fs.writeFileSync(codeFile, JSON.stringify({ mcpServers: { 'worship-presentation': { type: 'http', url: 'http://old' } } }));

  assert.equal((await state('claude-code')).connected, false);
  assert.deepEqual(calls, [], 'the account is not checked before connecting');
  assert.deepEqual(await client.connect('claude-code'), { ok: true });
  assert.deepEqual(calls, [
    'mcp remove --scope user worship-presentation',
    `mcp add --transport http --scope user worship-presentation ${URL_}`,
  ]);
  assert.deepEqual(await client.connect('claude-code'), { ok: true });
  assert.equal(calls.length, 2, 'connecting again changes nothing');

  const current = await state('claude-code');
  assert.deepEqual([current.connected, current.signIn, current.canOpen], [true, 'needed', true]);
  assert.ok(!JSON.stringify(current).includes('example.com'), 'account details never leave this module');

  assert.deepEqual(await client.open('claude-code', 'sign-in'), { ok: true });
  assert.deepEqual(await client.open('claude-code', 'start'), { ok: true });
  assert.deepEqual(calls.slice(-2), ['terminal: auth login', 'terminal: ']);

  assert.deepEqual(await client.disconnect('claude-code'), { ok: true });
  assert.equal((await state('claude-code')).connected, false);
});

test('Claude Code: a command that reports success but changes nothing is a failure', async (t) => {
  const { client, bin } = setup(t, { run: async () => ({ ok: true, stdout: '' }) });
  fs.writeFileSync(path.join(bin, 'claude.exe'), '');
  assert.deepEqual(await client.connect('claude-code'), { ok: false, error: 'failed' });
});

test('Codex: works without the codex command, and an unclear file is left alone', async (t) => {
  const { client, state, home, calls } = setup(t);
  const file = path.join(home, '.codex', 'config.toml');
  fs.mkdirSync(path.dirname(file));
  assert.deepEqual(await client.connect('codex'), { ok: true });
  assert.equal(fs.readFileSync(file, 'utf8'), CODEX);
  const current = await state('codex');
  assert.deepEqual([current.connected, current.signIn, current.canOpen], [true, 'unknown', false]);
  assert.deepEqual(await client.disconnect('codex'), { ok: true });
  assert.equal(fs.readFileSync(file, 'utf8').trim(), '');

  fs.writeFileSync(file, 'mcp_servers = {}\n');
  assert.deepEqual(await client.connect('codex'), { ok: false, error: 'config-unreadable' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'mcp_servers = {}\n');
  assert.deepEqual(calls, []);
});

test('commands are only taken from safe, absolute folders', { skip: process.platform !== 'win32' }, (t) => {
  const { home, options } = setup(t);
  const store = path.join(home, 'Microsoft', 'WindowsApps');
  const unsafe = path.join(home, '100%PATH%');
  const good = path.join(home, 'tools & more');
  for (const dir of [store, unsafe, good]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'claude.cmd'), '');
  }
  const find = (...dirs: string[]) => findCli('claude', { ...options, env: { PATH: dirs.join(';') } });
  assert.equal(find('.', 'relative', store, unsafe), null);
  assert.equal(find(store, unsafe, good), path.join(good, 'claude.cmd'));
});

test('an npm-installed command runs from a folder with spaces and symbols', { skip: process.platform !== 'win32' }, async (t) => {
  const { home, options } = setup(t);
  const dir = path.join(home, 'tools & (more)');
  fs.mkdirSync(dir);
  const cli = path.join(dir, 'claude.cmd');
  fs.writeFileSync(cli, '@echo off\r\necho [%1] [%2]\r\nexit /b %3\r\n');
  const host = { ...options, env: process.env };
  assert.deepEqual(await runCli(cli, ['auth', 'status', '0'], host), { ok: true, stdout: '[auth] [status]\r\n' });
  assert.equal((await runCli(cli, ['auth', 'status', '1'], host)).ok, false);
});

test('a terminal window really starts the command, even from a folder with symbols', { skip: process.platform !== 'win32' }, async (t) => {
  const { home, options } = setup(t);
  const dir = path.join(home, 'tools & (more)');
  fs.mkdirSync(dir);
  const cli = path.join(dir, 'claude.cmd');
  // "exit" closes the window again.
  fs.writeFileSync(cli, '@echo off\r\necho [%1] [%2]> "%~dp0started.tmp"\r\nren "%~dp0started.tmp" started.txt\r\nexit\r\n');
  assert.equal(await openInTerminal(cli, ['auth', 'login'], { ...options, env: process.env }, home), true);
  const marker = path.join(dir, 'started.txt');
  for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(fs.readFileSync(marker, 'utf8').trim(), '[auth] [login]');
  await new Promise((resolve) => setTimeout(resolve, 500));
});
