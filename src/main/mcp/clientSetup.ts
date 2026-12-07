import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { MCP_SERVER_NAME, type McpClientId, type McpClientResult, type McpClientState } from '../../shared/mcp';
import { bridgeCommand, writeBridgeFiles, type BridgeScripts } from './bridgeFiles';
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
import { findCli, openInTerminal, runCli, type CliHost, type RunResult } from './clientCli';

export interface ClientSetupOptions extends CliHost {
  url: string;
  version: string;
  bridgeDir: string;
  scripts: BridgeScripts;
  run?: (cli: string, args: readonly string[]) => Promise<RunResult>;
  openTerminal?: (cli: string, args: readonly string[]) => Promise<boolean>;
}

const SIGN_IN = { 'claude-code': ['auth', 'login'], codex: ['login'] } as const;

class SetupError extends Error {
  constructor(readonly code: NonNullable<McpClientResult['error']>) {
    super(code);
  }
}

function readIfExists(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

const isFolder = (dir: string) => {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** Changes a settings file safely: keeps a backup, replaces the file in one step. */
function editFile(file: string, edit: (text: string) => string | null): void {
  // Some people keep these files as links into another folder; write to the real file.
  const before = readIfExists(file);
  const target = before === null ? file : fs.realpathSync(file);
  const next = edit(before ?? '');
  if (next === null) return;
  const mode = before === null ? 0o600 : fs.statSync(target).mode;
  if (before !== null) fs.copyFileSync(target, `${target}.wpa-backup`);
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, next, { encoding: 'utf8', mode });
    // The AI app may have saved its own change meanwhile; never overwrite that.
    if (readIfExists(target) !== before) throw new SetupError('failed');
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Finds the AI apps on this computer and adds or removes only this app's entry in their settings. */
export class ClientSetup {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly run: (cli: string, args: readonly string[]) => Promise<RunResult>;
  private readonly openTerminal: (cli: string, args: readonly string[]) => Promise<boolean>;

  constructor(private readonly options: ClientSetupOptions) {
    this.run = options.run ?? ((cli, args) => runCli(cli, args, options));
    this.openTerminal = options.openTerminal ?? ((cli, args) => openInTerminal(cli, args, options, options.bridgeDir));
  }

  list(): Promise<McpClientState[]> {
    return this.enqueue(() => Promise.all([this.desktopState(), this.claudeCodeState(), this.codexState()]));
  }

  connect(id: McpClientId): Promise<McpClientResult> {
    return this.change(id, async () => {
      if (id === 'claude-desktop') return this.connectDesktop();
      if (id === 'claude-code') return this.connectClaudeCode();
      if (!this.codexInstalled()) throw new SetupError('not-found');
      fs.mkdirSync(this.codexDir(), { recursive: true });
      editFile(this.codexFile(), (text) => addCodexEntry(text, this.options.url));
    });
  }

  disconnect(id: McpClientId): Promise<McpClientResult> {
    return this.change(id, async () => {
      if (id === 'claude-desktop') {
        for (const file of this.desktopFiles()) editFile(file, removeDesktopEntry);
        fs.rmSync(this.options.bridgeDir, { recursive: true, force: true });
      } else if (id === 'claude-code') {
        if (this.claudeCodeEntry() === null) return;
        await this.claude(['mcp', 'remove', '--scope', 'user', MCP_SERVER_NAME]);
        if (this.claudeCodeEntry() !== null) throw new SetupError('failed');
      } else {
        editFile(this.codexFile(), removeCodexEntry);
      }
    });
  }

  /** Opens the official sign-in, or the tool itself, in a terminal window. This app never sees the account. */
  open(id: McpClientId, what: 'sign-in' | 'start'): Promise<McpClientResult> {
    return this.change(id, async () => {
      if (id === 'claude-desktop') throw new SetupError('failed');
      const cli = findCli(id === 'codex' ? 'codex' : 'claude', this.options);
      if (!cli) throw new SetupError('not-found');
      if (!(await this.openTerminal(cli, what === 'sign-in' ? SIGN_IN[id] : []))) throw new SetupError('failed');
    });
  }

  /** After an update, a connected Claude Desktop must get the new tool list. */
  refreshBridge(): void {
    if (!isFolder(this.options.bridgeDir)) return;
    try {
      this.writeBridge();
    } catch (error) {
      console.error('[mcp] could not update the Claude Desktop bridge:', error);
    }
  }

  private change(id: McpClientId, task: () => void | Promise<void>): Promise<McpClientResult> {
    return this.enqueue(async () => {
      try {
        await task();
        return { ok: true };
      } catch (error) {
        if (error instanceof SetupError) return { ok: false, error: error.code };
        if (error instanceof ConfigError) return { ok: false, error: 'config-unreadable' };
        // Error text can contain parts of a settings file, so only the code is logged.
        console.error(`[mcp] ${id} setup failed:`, (error as NodeJS.ErrnoException)?.code ?? 'unknown');
        return { ok: false, error: 'failed' };
      }
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  // ─── Claude Desktop (Chat and the Code tab) ───────────────────────────────

  /** Every settings folder in use: the Microsoft Store version keeps its own copy. */
  private desktopFiles(): string[] {
    const { platform, env, home } = this.options;
    const folders: string[] = [];
    if (platform === 'darwin') folders.push(path.join(home, 'Library', 'Application Support', 'Claude'));
    if (platform === 'win32') {
      if (env.APPDATA) folders.push(path.join(env.APPDATA, 'Claude'));
      const packages = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Packages') : '';
      if (packages && isFolder(packages)) {
        for (const name of fs.readdirSync(packages)) {
          if (/^Claude_[a-z0-9]+$/i.test(name)) folders.push(path.join(packages, name, 'LocalCache', 'Roaming', 'Claude'));
        }
      }
    }
    return folders.filter(isFolder).map((folder) => path.join(folder, 'claude_desktop_config.json'));
  }

  private writeBridge(): void {
    const { bridgeDir, platform, scripts, url, version } = this.options;
    writeBridgeFiles(bridgeDir, platform, scripts, url, version);
  }

  private bridge() {
    return bridgeCommand(this.options.bridgeDir, this.options.platform, this.options.env);
  }

  private connectDesktop(): void {
    const bridge = this.bridge();
    const files = this.desktopFiles();
    if (!bridge || !files.length) throw new SetupError('not-found');
    // Check every file first, so one unreadable file doesn't leave a half-finished setup.
    for (const file of files) addDesktopEntry(readIfExists(file) ?? '', bridge);
    this.writeBridge();
    for (const file of files) editFile(file, (text) => addDesktopEntry(text, bridge));
  }

  private async desktopState(): Promise<McpClientState> {
    const bridge = this.bridge();
    const files = bridge ? this.desktopFiles() : [];
    let connected = false;
    try {
      connected =
        !!bridge &&
        files.length > 0 &&
        isFolder(this.options.bridgeDir) &&
        files.every((file) => hasDesktopEntry(readIfExists(file) ?? '', bridge));
    } catch {
      /* unreadable settings: "Connect" explains it */
    }
    return { id: 'claude-desktop', installed: files.length > 0, connected, signIn: 'unknown', canOpen: false };
  }

  // ─── Claude Code ──────────────────────────────────────────────────────────

  private claudeCodeEntry(): string | null {
    const { env, home } = this.options;
    const file = path.join(env.CLAUDE_CONFIG_DIR || home, '.claude.json');
    return claudeCodeUrl(readIfExists(file) ?? '');
  }

  private async claude(args: readonly string[]): Promise<RunResult> {
    const cli = findCli('claude', this.options);
    if (!cli) throw new SetupError('not-found');
    return this.run(cli, args);
  }

  private async connectClaudeCode(): Promise<void> {
    const { url } = this.options;
    const current = this.claudeCodeEntry();
    if (current === url) return;
    if (current !== null) await this.claude(['mcp', 'remove', '--scope', 'user', MCP_SERVER_NAME]);
    await this.claude(['mcp', 'add', '--transport', 'http', '--scope', 'user', MCP_SERVER_NAME, url]);
    if (this.claudeCodeEntry() !== url) throw new SetupError('failed');
  }

  private async claudeCodeState(): Promise<McpClientState> {
    const cli = findCli('claude', this.options);
    let connected = false;
    try {
      connected = !!cli && this.claudeCodeEntry() === this.options.url;
    } catch {
      /* unreadable settings: "Connect" explains it */
    }
    let signIn: McpClientState['signIn'] = 'unknown';
    if (cli && connected) {
      // Only this yes/no answer is used; account details are never kept, logged or passed on.
      const { stdout } = await this.run(cli, ['auth', 'status']);
      const answer = /"loggedIn"\s*:\s*(true|false)/.exec(stdout)?.[1];
      if (answer) signIn = answer === 'true' ? 'ok' : 'needed';
    }
    return { id: 'claude-code', installed: !!cli, connected, signIn, canOpen: !!cli };
  }

  // ─── Codex (CLI, IDE extension and the ChatGPT desktop app) ───────────────

  private codexDir(): string {
    return this.options.env.CODEX_HOME || path.join(this.options.home, '.codex');
  }

  private codexFile(): string {
    return path.join(this.codexDir(), 'config.toml');
  }

  private codexInstalled(): boolean {
    return isFolder(this.codexDir()) || !!findCli('codex', this.options);
  }

  private async codexState(): Promise<McpClientState> {
    const cli = findCli('codex', this.options);
    let connected = false;
    try {
      connected = hasCodexEntry(readIfExists(this.codexFile()) ?? '', this.options.url);
    } catch {
      /* unreadable settings: "Connect" explains it */
    }
    let signIn: McpClientState['signIn'] = 'unknown';
    if (cli && connected) signIn = (await this.run(cli, ['login', 'status'])).ok ? 'ok' : 'needed';
    return { id: 'codex', installed: this.codexInstalled(), connected, signIn, canOpen: !!cli };
  }
}
