import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MCP_SERVER_NAME, type McpToolName, type McpToolResult } from '../../shared/mcp';
import { isMcpToolName, MCP_INSTRUCTIONS, MCP_TOOLS } from './toolDefinitions';

/**
 * A minimal, stateless MCP server (Streamable HTTP, tools only) for AI apps on this computer.
 *
 * There is no key, so what it accepts is kept narrow:
 * - it listens on 127.0.0.1 only and is never part of the phone server or its tunnel;
 * - the Host must be this exact local address (blocks DNS rebinding);
 * - any request with browser headers is refused (web pages can't call it);
 * - only JSON POST bodies of limited size are read.
 */

const LATEST_PROTOCOL = '2025-11-25';
const PROTOCOLS: readonly string[] = [LATEST_PROTOCOL, '2025-06-18'];
/** Used when a client sends no version header, as the specification requires. */
const ASSUMED_PROTOCOL = '2025-03-26';
const HOST = '127.0.0.1';
const PATH = '/mcp';
const MAX_BODY = 256 * 1024;
const MAX_CONCURRENT_CALLS = 8;

export interface McpServerOptions {
  port: number;
  version: string;
  callTool: (tool: McpToolName, args: Record<string, unknown>) => Promise<McpToolResult>;
  /** Called for each accepted request; `client` is set when a client introduces itself. */
  onActivity?: (client?: string) => void;
}

type JsonObject = Record<string, unknown>;
type RpcId = string | number | null;

const isObject = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value);
const rpcError = (id: RpcId, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
const rpcResult = (id: RpcId, result: JsonObject) => ({ jsonrpc: '2.0', id, result });

function send(res: http.ServerResponse, status: number, body?: JsonObject, headers: http.OutgoingHttpHeaders = {}): void {
  if (res.destroyed || res.headersSent) return;
  const text = body ? JSON.stringify(body) : '';
  res.writeHead(status, {
    ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(text);
}

/** Resolves to null when the body is larger than allowed. */
async function readBody(req: http.IncomingMessage): Promise<string | null> {
  if (Number(req.headers['content-length']) > MAX_BODY) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class McpHttpServer {
  private server: http.Server | null = null;
  private activeCalls = 0;

  constructor(private readonly options: McpServerOptions) {}

  get port(): number {
    return (this.server?.address() as AddressInfo | null)?.port ?? 0;
  }

  /** Rejects with the listen error (e.g. EADDRINUSE). */
  async start(): Promise<void> {
    if (this.server) return;
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((error: unknown) => {
        if (!req.destroyed) console.error('[mcp] request failed:', error);
        send(res, 500, rpcError(null, -32603, 'Internal error'));
      });
    });
    server.headersTimeout = 10_000;
    server.requestTimeout = 15_000;
    server.maxConnections = 32;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ port: this.options.port, host: HOST, exclusive: true }, () => {
        server.off('error', reject);
        resolve();
      });
    });
    server.on('error', (error) => console.error('[mcp] server error:', error));
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const host = req.headers.host?.toLowerCase();
    if (host !== `${HOST}:${this.port}` && host !== `localhost:${this.port}`) return this.refuse(req, res, 403, 'Forbidden host');
    // MCP clients are not web pages. Browsers always send one of these on cross-site requests.
    if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined) {
      return this.refuse(req, res, 403, 'Web pages cannot use this server');
    }
    if (req.url !== PATH) return this.refuse(req, res, 404, 'Not found');
    // Stateless: there is no event stream to open (GET) and no session to end (DELETE).
    if (req.method !== 'POST') return this.refuse(req, res, 405, 'Method not allowed', { Allow: 'POST' });
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
      return this.refuse(req, res, 415, 'Content-Type must be application/json');
    }

    const body = await readBody(req);
    if (body === null) return this.refuse(req, res, 413, 'Request is too large');
    let message: unknown;
    try {
      message = JSON.parse(body);
    } catch {
      return send(res, 400, rpcError(null, -32700, 'Parse error'));
    }
    if (!isObject(message) || message.jsonrpc !== '2.0') return send(res, 400, rpcError(null, -32600, 'Invalid request'));

    const { method, id } = message;
    const hasId = typeof id === 'string' || typeof id === 'number';
    const version = req.headers['mcp-protocol-version'] ?? ASSUMED_PROTOCOL;
    if (method !== 'initialize' && version !== ASSUMED_PROTOCOL && !PROTOCOLS.includes(String(version))) {
      return send(res, 400, rpcError(hasId ? id : null, -32600, `Unsupported protocol version. Supported: ${PROTOCOLS.join(', ')}`));
    }
    // Notifications and client responses need no answer.
    if (id === undefined || (method === undefined && hasId)) return send(res, 202);
    if (!hasId || typeof method !== 'string') return send(res, 400, rpcError(null, -32600, 'Invalid request'));

    send(res, 200, await this.dispatch(id, method, isObject(message.params) ? message.params : {}));
  }

  private async dispatch(id: string | number, method: string, params: JsonObject): Promise<JsonObject> {
    const { onActivity, version, callTool } = this.options;
    switch (method) {
      case 'initialize': {
        const client = isObject(params.clientInfo) && typeof params.clientInfo.name === 'string' ? params.clientInfo.name : '';
        onActivity?.(client.slice(0, 60) || undefined);
        const requested = params.protocolVersion;
        return rpcResult(id, {
          protocolVersion: typeof requested === 'string' && PROTOCOLS.includes(requested) ? requested : LATEST_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: MCP_SERVER_NAME, title: 'Worship Presentation Assistant', version },
          instructions: MCP_INSTRUCTIONS,
        });
      }
      case 'ping':
        return rpcResult(id, {});
      case 'tools/list':
        onActivity?.();
        return rpcResult(id, { tools: MCP_TOOLS as unknown as JsonObject[] });
      case 'tools/call': {
        if (!isMcpToolName(params.name)) return rpcError(id, -32602, 'Unknown tool');
        const args = params.arguments ?? {};
        if (!isObject(args)) return rpcError(id, -32602, 'Tool arguments must be an object');
        if (this.activeCalls >= MAX_CONCURRENT_CALLS) return rpcError(id, -32000, 'Too many requests at once');
        onActivity?.();
        this.activeCalls++;
        try {
          const result = await callTool(params.name, args);
          return rpcResult(id, {
            content: [{ type: 'text', text: result.ok ? JSON.stringify(result.data) : result.error }],
            isError: !result.ok,
          });
        } finally {
          this.activeCalls--;
        }
      }
      default:
        return rpcError(id, -32601, 'Method not found');
    }
  }

  /** Refused requests are closed, so an unread body is never processed. */
  private refuse(req: http.IncomingMessage, res: http.ServerResponse, status: number, message: string, headers = {}): void {
    req.resume();
    send(res, status, rpcError(null, -32000, message), { Connection: 'close', ...headers });
  }
}
