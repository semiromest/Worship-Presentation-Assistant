import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { McpStatus, McpToolName, McpToolRequest, McpToolResult } from '../../shared/mcp';
import { McpHttpServer } from './mcpServer';

const TOOL_TIMEOUT_MS = 20_000;
/** The control window stops making changes this long before the client is told "timed out". */
const COMMIT_MARGIN_MS = 1_000;

export interface McpServiceOptions {
  settingsFile: string;
  port: number;
  version: string;
  /** Delivers a tool call to the control window; false when there is no window. */
  sendToControl: (request: McpToolRequest) => boolean;
  /** True while anything is shown to an audience; slides can't be added then. */
  isLive: () => boolean;
  onStatus: (status: McpStatus) => void;
  timeoutMs?: number;
}

/** Off by default. Nothing listens until the user turns it on in Settings. */
export class McpService {
  private enabled: boolean;
  private server: McpHttpServer | null = null;
  private error: McpStatus['error'];
  private lastClient?: string;
  private lastActivity?: number;
  /** Turning the server on and off quickly must never leave it in the wrong state. */
  private queue: Promise<unknown> = Promise.resolve();
  private pending = new Map<string, (result: McpToolResult) => void>();

  constructor(private readonly options: McpServiceOptions) {
    this.enabled = this.readEnabled();
  }

  status(): McpStatus {
    return {
      enabled: this.enabled,
      running: this.server !== null,
      url: `http://127.0.0.1:${this.server?.port || this.options.port}/mcp`,
      error: this.error,
      lastClient: this.lastClient,
      lastActivity: this.lastActivity,
    };
  }

  /** Starts the server at launch, only if the user turned it on before. */
  init(): Promise<McpStatus> {
    return this.enqueue(() => this.apply());
  }

  /** Also used to try again after a start error. */
  setEnabled(enabled: boolean): Promise<McpStatus> {
    return this.enqueue(async () => {
      // Save first: if that fails, what runs now still matches the next launch.
      this.writeEnabled(enabled);
      this.enabled = enabled;
      await this.apply();
    });
  }

  dispose(): Promise<McpStatus> {
    return this.enqueue(() => this.stop());
  }

  /** The control window's answer to a tool call. Late or unknown answers are ignored. */
  respond(id: unknown, result: unknown): void {
    if (typeof id !== 'string') return;
    const value = result as Partial<{ ok: boolean; data: unknown; error: unknown }> | null;
    if (value?.ok === true && value.data && typeof value.data === 'object') {
      this.pending.get(id)?.({ ok: true, data: value.data as Record<string, unknown> });
    } else {
      const error = typeof value?.error === 'string' ? value.error : 'The app could not complete this request.';
      this.pending.get(id)?.({ ok: false, error });
    }
  }

  private enqueue(task: () => Promise<void>): Promise<McpStatus> {
    const run = this.queue.then(task).then(() => {
      const status = this.status();
      this.options.onStatus(status);
      return status;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private async apply(): Promise<void> {
    this.error = undefined;
    if (!this.enabled) return this.stop();
    if (this.server) return;
    const server = new McpHttpServer({
      port: this.options.port,
      version: this.options.version,
      callTool: (tool, args) => this.callTool(tool, args),
      onActivity: (client) => {
        this.lastActivity = Date.now();
        if (client) this.lastClient = client;
        this.options.onStatus(this.status());
      },
    });
    try {
      await server.start();
      this.server = server;
    } catch (error) {
      const inUse = ['EADDRINUSE', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '');
      this.error = inUse ? 'port-in-use' : 'start-failed';
      console.error('[mcp] could not start:', error);
    }
  }

  private async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.lastClient = undefined;
    this.lastActivity = undefined;
    for (const settle of [...this.pending.values()]) settle({ ok: false, error: 'The MCP connection was turned off.' });
    await server?.stop();
  }

  private callTool(tool: McpToolName, args: Record<string, unknown>): Promise<McpToolResult> {
    if (tool === 'add_to_presentation' && this.options.isLive()) {
      return Promise.resolve({
        ok: false,
        error: 'Something is being shown or shared live. Slides can only be added while nothing is live.',
      });
    }
    const timeout = this.options.timeoutMs ?? TOOL_TIMEOUT_MS;
    const id = randomUUID();
    return new Promise((resolve) => {
      const settle = (result: McpToolResult) => {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(result);
      };
      const timer = setTimeout(
        () => settle({ ok: false, error: 'The app did not answer in time. Check get_presentation before trying again.' }),
        timeout
      );
      this.pending.set(id, settle);
      const deadline = Date.now() + Math.max(0, timeout - COMMIT_MARGIN_MS);
      if (!this.options.sendToControl({ id, tool, args, deadline })) {
        settle({ ok: false, error: 'The app window is closed. Ask the user to open it.' });
      }
    });
  }

  private readEnabled(): boolean {
    try {
      return JSON.parse(fs.readFileSync(this.options.settingsFile, 'utf-8'))?.enabled === true;
    } catch {
      return false;
    }
  }

  private writeEnabled(enabled: boolean): void {
    const file = this.options.settingsFile;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ enabled }), 'utf-8');
    fs.renameSync(temp, file);
  }
}
