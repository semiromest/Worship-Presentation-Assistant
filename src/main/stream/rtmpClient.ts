/**
 * Our own RTMP/RTMPS publisher: sends the encoder's FLV tags to YouTube, Facebook, Instagram or any
 * RTMP server without a second ffmpeg process, so the stream key never appears in a command line, and
 * reports exactly what the server said (Publish.Start = live, BadName = wrong key).
 *
 * RTMP in short (Adobe RTMP spec 1.0):
 * - handshake: C0 (version 3) + C1 (1536 bytes) → S0 S1 S2 → C2 (echo of S1);
 * - then messages split into chunks: basic header (fmt, chunk stream id), message header
 *   (fmt 0: timestamp 3, length 3, type 1, stream id 4 little-endian; fmt 1/2/3 reuse the previous
 *   chunk's fields), extended timestamp when ≥ 0xFFFFFF, payload of at most "chunk size" bytes;
 * - publish: connect → releaseStream, FCPublish, createStream → publish → onStatus Publish.Start,
 *   then @setDataFrame/onMetaData, audio (type 8) and video (type 9) messages.
 */
import { EventEmitter } from 'node:events';
import net from 'node:net';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import type { LiveErrorCode } from '../../shared/liveStream';
import { decodeAmf0, encodeAmf0, type AmfValue } from './amf0';

export const MSG_SET_CHUNK_SIZE = 1;
export const MSG_ABORT = 2;
export const MSG_ACK = 3;
export const MSG_USER_CONTROL = 4;
export const MSG_WINDOW_ACK_SIZE = 5;
export const MSG_SET_PEER_BANDWIDTH = 6;
export const MSG_AUDIO = 8;
export const MSG_VIDEO = 9;
export const MSG_DATA_AMF0 = 18;
export const MSG_COMMAND_AMF0 = 20;

const HANDSHAKE_SIZE = 1536;
const OUT_CHUNK_SIZE = 4096;
const MAX_MESSAGE = 8 * 1024 * 1024;
const CS_CONTROL = 2, CS_COMMAND = 3, CS_AUDIO = 4, CS_DATA = 5, CS_VIDEO = 6, CS_STREAM = 8;
const TX_CONNECT = 1, TX_RELEASE = 2, TX_FCPUBLISH = 3, TX_CREATE = 4, TX_PUBLISH = 5;

export class RtmpError extends Error {
  /**
   * `afterPublish`: the server hung up right after the publish request without saying why. That is how
   * YouTube, Facebook and Instagram refuse a wrong or expired key, but it can also be a passing hiccup.
   */
  constructor(readonly code: LiveErrorCode, message: string, readonly afterPublish = false) { super(message); }
}

export interface RtmpMessage { type: number; streamId: number; timestamp: number; body: Buffer }

// ─── Target ──────────────────────────────────────────────────────────────────

export interface RtmpTarget {
  secure: boolean;
  host: string;
  port: number;
  app: string;
  tcUrl: string;
  /** Stream name to publish (the key, after any extra path of the server URL). */
  stream: string;
}

/** Splits "<server>" + key the way ffmpeg does: the first path part is the app, the rest + key the stream. */
export function parseTarget(server: string, key: string): RtmpTarget {
  const m = /^(rtmps?):\/\/(\[[^\]]+\]|[^\s/:?#]+)(?::(\d{1,5}))?(\/[^\s?#]*)?(\?[^\s#]*)?$/i.exec(server.trim());
  if (!m) throw new RtmpError('protocol', 'Not an RTMP address');
  const secure = m[1].toLowerCase() === 'rtmps';
  const host = m[2].replace(/^\[|\]$/g, '');
  const port = m[3] ? Number(m[3]) : secure ? 443 : 1935;
  if (!port || port > 65535) throw new RtmpError('protocol', 'Bad port');
  const parts = (m[4] ?? '').split('/').filter(Boolean);
  const app = (parts.shift() ?? '') + (m[5] ?? '');
  const stream = [...parts, key].filter(Boolean).join('/');
  const tcUrl = `${m[1].toLowerCase()}://${m[2]}${m[3] ? `:${m[3]}` : ''}/${app}`;
  return { secure, host, port, app, tcUrl, stream };
}

// ─── Chunk stream ────────────────────────────────────────────────────────────

/** Message → chunks (always a full fmt-0 header for the first chunk: simple and accepted everywhere). */
export function encodeChunks(csid: number, type: number, streamId: number, timestamp: number, body: Buffer, chunkSize = OUT_CHUNK_SIZE): Buffer {
  const ts = Math.max(0, Math.floor(timestamp)) >>> 0;
  const extended = ts >= 0xffffff;
  const header = Buffer.alloc(12 + (extended ? 4 : 0));
  header[0] = csid & 0x3f;
  header.writeUIntBE(extended ? 0xffffff : ts, 1, 3);
  header.writeUIntBE(body.length, 4, 3);
  header[7] = type;
  header.writeUInt32LE(streamId >>> 0, 8);
  if (extended) header.writeUInt32BE(ts, 12);
  const parts: Buffer[] = [header];
  const cont = Buffer.alloc(1 + (extended ? 4 : 0));
  cont[0] = 0xc0 | (csid & 0x3f);
  if (extended) cont.writeUInt32BE(ts, 1);
  for (let offset = 0; offset < body.length || offset === 0; offset += chunkSize) {
    if (offset > 0) parts.push(cont);
    parts.push(body.subarray(offset, Math.min(body.length, offset + chunkSize)));
    if (body.length === 0) break;
  }
  return Buffer.concat(parts);
}

interface InStream { timestamp: number; delta: number; length: number; type: number; streamId: number; extended: boolean; parts: Buffer[]; received: number }

/** Reassembles the server's chunks into messages, across arbitrary read boundaries. */
export class ChunkReader {
  chunkSize = 128;
  private buffer: Buffer = Buffer.alloc(0);
  private readonly streams = new Map<number, InStream>();

  push(data: Buffer): RtmpMessage[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, data]) : data;
    const out: RtmpMessage[] = [];
    let o = 0;
    for (;;) {
      const b = this.buffer;
      if (b.length - o < 1) break;
      const fmt = b[o] >> 6;
      let csid = b[o] & 0x3f;
      let p = o + 1;
      if (csid === 0) { if (b.length - p < 1) break; csid = 64 + b[p]; p += 1; }
      else if (csid === 1) { if (b.length - p < 2) break; csid = 64 + b[p] + b[p + 1] * 256; p += 2; }
      const headerSize = [11, 7, 3, 0][fmt];
      if (b.length - p < headerSize) break;
      const prev = this.streams.get(csid);
      if (fmt !== 0 && !prev) throw new RtmpError('protocol', `Chunk stream ${csid} starts without a full header`);
      const s: InStream = prev ?? { timestamp: 0, delta: 0, length: 0, type: 0, streamId: 0, extended: false, parts: [], received: 0 };
      let tsField = 0;
      if (fmt <= 2) tsField = b.readUIntBE(p, 3);
      const extended = fmt <= 2 ? tsField === 0xffffff : s.extended;
      if (extended && b.length - (p + headerSize) < 4) break;
      const extTs = extended ? b.readUInt32BE(p + headerSize) : 0;
      const length = fmt <= 1 ? b.readUIntBE(p + 3, 3) : s.length;
      if (length > MAX_MESSAGE) throw new RtmpError('protocol', 'Message too large');
      const payloadStart = p + headerSize + (extended ? 4 : 0);
      // A new message (fmt 0–2) needs its whole length; a fmt-3 chunk continues the current one.
      const chunk = Math.min(this.chunkSize, fmt !== 3 ? length : length - s.received);
      if (b.length - payloadStart < chunk) break;
      // Header complete and payload here: commit.
      if (fmt === 0) { s.timestamp = extended ? extTs : tsField; s.delta = 0; }
      else if (fmt === 1 || fmt === 2) { s.delta = extended ? extTs : tsField; s.timestamp += s.delta; }
      else if (s.received === 0) s.timestamp += s.delta;
      if (fmt === 0) s.streamId = b.readUInt32LE(p + 7);
      if (fmt <= 1) { s.length = length; s.type = b[p + 6]; }
      if (fmt !== 3) { s.parts = []; s.received = 0; }
      s.extended = extended;
      s.parts.push(Buffer.from(b.subarray(payloadStart, payloadStart + chunk)));
      s.received += chunk;
      this.streams.set(csid, s);
      o = payloadStart + chunk;
      if (s.received >= s.length) {
        const body = s.parts.length === 1 ? s.parts[0] : Buffer.concat(s.parts);
        s.parts = [];
        s.received = 0;
        const message = { type: s.type, streamId: s.streamId, timestamp: s.timestamp >>> 0, body };
        if (message.type === MSG_SET_CHUNK_SIZE && body.length >= 4) this.chunkSize = Math.max(1, Math.min(0x7fffffff, body.readUInt32BE(0) & 0x7fffffff));
        if (message.type === MSG_ABORT && body.length >= 4) { const a = this.streams.get(body.readUInt32BE(0)); if (a) { a.parts = []; a.received = 0; } }
        out.push(message);
      }
    }
    this.buffer = o >= this.buffer.length ? Buffer.alloc(0) : Buffer.from(this.buffer.subarray(o));
    return out;
  }
}

// ─── Publisher ───────────────────────────────────────────────────────────────

export interface SocketLike {
  write(data: Buffer): boolean;
  end(): void;
  destroy(): void;
  readonly writableLength: number;
  readonly bytesWritten: number;
  readonly remoteFamily?: string;
  on(event: 'data', cb: (data: Buffer) => void): unknown;
  on(event: 'error', cb: (error: Error) => void): unknown;
  on(event: 'close', cb: () => void): unknown;
  on(event: 'connect' | 'secureConnect', cb: () => void): unknown;
}

export type ConnectFn = (target: RtmpTarget, family?: 4) => SocketLike;

const defaultConnect: ConnectFn = (t, family) => {
  const socket = t.secure
    // tls.connect passes `family` on to the TCP connect; its typings just do not list it.
    ? tls.connect({ host: t.host, port: t.port, family, servername: net.isIP(t.host) ? undefined : t.host } as tls.ConnectionOptions)
    : net.connect({ host: t.host, port: t.port, family });
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 10_000);
  return socket;
};

/** Network/TLS socket errors in the app's terms. */
export function socketError(error: NodeJS.ErrnoException, target: Pick<RtmpTarget, 'host' | 'port'>): RtmpError {
  const code = error.code ?? '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_FAIL') return new RtmpError('network', `Failed to resolve hostname ${target.host}`);
  if (code === 'ECONNREFUSED') return new RtmpError('network', `Connection refused (${target.host}:${target.port})`);
  if (code === 'ETIMEDOUT') return new RtmpError('network', 'Connection timed out');
  if (code === 'ECONNRESET' || code === 'EPIPE') return new RtmpError('network', 'Connection reset by the server');
  if (/^(ERR_SSL|ERR_TLS|CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|ERR_OSSL)/.test(code) || /\b(ssl|tls|certificate)\b/i.test(error.message)) {
    return new RtmpError('tls', `TLS: ${error.message}`);
  }
  return new RtmpError('network', error.message || code || 'Network error');
}

/** What an onStatus / _error from the server means. */
export function statusError(info: AmfValue, fallback: string): RtmpError {
  const o = info && typeof info === 'object' && !Array.isArray(info) ? info : {};
  const code = typeof o.code === 'string' ? o.code : '';
  const description = typeof o.description === 'string' ? o.description : '';
  const text = [code, description].filter(Boolean).join(': ') || fallback;
  if (/BadName|Denied|Rejected|Unauthori[sz]ed|Forbidden|auth|invalid (stream )?key/i.test(`${code} ${description}`)) return new RtmpError('auth', text);
  return new RtmpError('unknown', text);
}

type Phase = 'idle' | 'connecting' | 'handshake' | 'connect' | 'create' | 'publish' | 'publishing' | 'closed';

export interface RtmpPublisherOptions {
  connect?: ConnectFn;
  flashVer?: string;
  /**
   * An IPv6 connection that opens but does not get through the TLS/RTMP handshake in this time is
   * retried over IPv4 (a broken IPv6 path drops the large handshake packets; seen with YouTube).
   */
  ipv6StallMs?: number;
}

/**
 * Events: 'publishing' (the server accepted the stream), 'error' (RtmpError; the connection is gone),
 * 'close' (ended without an error, e.g. after close()).
 */
export class RtmpPublisher extends EventEmitter {
  private socket: SocketLike | null = null;
  private phase: Phase = 'idle';
  private readonly reader = new ChunkReader();
  private handshake: Buffer = Buffer.alloc(0);
  private streamId = 0;
  private received = 0;
  private acked = 0;
  private windowAck = 2_500_000;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly target: RtmpTarget, private readonly options: RtmpPublisherOptions = {}) { super(); }

  get publishing(): boolean { return this.phase === 'publishing'; }
  /** Bytes waiting in the socket (a slow link). */
  get queued(): number { return this.socket?.writableLength ?? 0; }
  get bytesWritten(): number { return this.socket?.bytesWritten ?? 0; }

  start(): void {
    if (this.phase !== 'idle') return;
    this.open();
  }

  private open(family?: 4): void {
    this.phase = 'connecting';
    this.handshake = Buffer.alloc(0);
    let socket: SocketLike;
    try { socket = (this.options.connect ?? defaultConnect)(this.target, family); }
    catch (error) { queueMicrotask(() => this.fail(socketError(error as NodeJS.ErrnoException, this.target))); return; }
    this.socket = socket;
    const mine = () => socket === this.socket;
    socket.on(this.target.secure ? 'secureConnect' : 'connect', () => { if (mine()) this.onConnected(); });
    socket.on('data', (data) => { if (mine()) this.onData(data); });
    socket.on('error', (error) => { if (mine()) this.fail(socketError(error as NodeJS.ErrnoException, this.target)); });
    socket.on('close', () => {
      if (!mine() || this.phase === 'closed') return;
      if (this.phase === 'publishing') this.fail(new RtmpError('network', 'Connection closed by the server'));
      else if (this.phase === 'publish') this.fail(new RtmpError('auth', 'The server closed the connection when the stream was sent: the stream key is wrong or has expired', true));
      else this.fail(new RtmpError('network', 'The server closed the connection before the stream started'));
    });
    if (family !== 4) {
      this.stallTimer = setTimeout(() => {
        this.stallTimer = null;
        if (!mine() || (this.phase !== 'connecting' && this.phase !== 'handshake') || socket.remoteFamily !== 'IPv6') return;
        this.socket = null;
        try { socket.destroy(); } catch { /* gone */ }
        this.open(4);
      }, this.options.ipv6StallMs ?? 6000);
      this.stallTimer.unref?.();
    }
  }

  private clearStall(): void {
    if (this.stallTimer) { clearTimeout(this.stallTimer); this.stallTimer = null; }
  }

  /** One FLV tag (type 8 audio, 9 video, 18 script data); ignored until the server accepted the stream. */
  sendTag(type: number, timestamp: number, body: Buffer): void {
    if (this.phase !== 'publishing') return;
    if (type === MSG_AUDIO) this.write(encodeChunks(CS_AUDIO, MSG_AUDIO, this.streamId, timestamp, body));
    else if (type === MSG_VIDEO) this.write(encodeChunks(CS_VIDEO, MSG_VIDEO, this.streamId, timestamp, body));
    else if (type === MSG_DATA_AMF0) {
      // A recorded onMetaData becomes @setDataFrame so the server keeps it for its viewers.
      const data = Buffer.concat([encodeAmf0('@setDataFrame'), body]);
      this.write(encodeChunks(CS_DATA, MSG_DATA_AMF0, this.streamId, 0, data));
    }
  }

  /** Ends the stream: tells the server it is over (the platform ends the broadcast at once), then closes. */
  close(): void {
    if (this.phase === 'closed') return;
    const socket = this.socket;
    const wasPublishing = this.phase === 'publishing';
    this.phase = 'closed';
    this.clearStall();
    if (socket) {
      try {
        if (wasPublishing) {
          this.command(0, 'FCUnpublish', 6, null, this.target.stream);
          this.command(0, 'deleteStream', 7, null, this.streamId);
        }
        socket.end();
      } catch { /* gone */ }
      const timer = setTimeout(() => { try { socket.destroy(); } catch { /* gone */ } }, 2000);
      timer.unref?.();
    }
    this.emit('close');
  }

  private write(data: Buffer): void {
    try { this.socket?.write(data); } catch { /* the close/error event follows */ }
  }

  private command(streamId: number, name: string, tx: number, ...args: AmfValue[]): void {
    const csid = streamId ? CS_STREAM : CS_COMMAND;
    this.write(encodeChunks(csid, MSG_COMMAND_AMF0, streamId, 0, encodeAmf0(name, tx, ...args)));
  }

  private control(type: number, body: Buffer): void {
    this.write(encodeChunks(CS_CONTROL, type, 0, 0, body));
  }

  private onConnected(): void {
    if (this.phase !== 'connecting') return;
    this.phase = 'handshake';
    const c1 = randomBytes(HANDSHAKE_SIZE);
    c1.writeUInt32BE(0, 0); // time
    c1.writeUInt32BE(0, 4); // zero: plain (not the Flash digest) handshake, which publishers use
    this.write(Buffer.concat([Buffer.from([3]), c1]));
  }

  private onData(data: Buffer): void {
    if (this.phase === 'closed') return;
    this.received += data.length;
    if (this.phase === 'handshake') {
      this.handshake = Buffer.concat([this.handshake, data]);
      const need = 1 + HANDSHAKE_SIZE * 2;
      if (this.handshake.length < need) return;
      if (this.handshake[0] !== 3) { this.fail(new RtmpError('protocol', `Not an RTMP server (version ${this.handshake[0]})`)); return; }
      const s1 = this.handshake.subarray(1, 1 + HANDSHAKE_SIZE);
      const rest = this.handshake.subarray(need);
      this.handshake = Buffer.alloc(0);
      this.write(Buffer.from(s1)); // C2
      this.afterHandshake();
      if (rest.length) this.messages(rest);
      return;
    }
    this.messages(data);
  }

  private afterHandshake(): void {
    this.clearStall();
    this.phase = 'connect';
    const size = Buffer.alloc(4); size.writeUInt32BE(OUT_CHUNK_SIZE);
    this.control(MSG_SET_CHUNK_SIZE, size);
    this.command(0, 'connect', TX_CONNECT, {
      app: this.target.app,
      type: 'nonprivate',
      flashVer: this.options.flashVer ?? 'FMLE/3.0 (compatible; FMSc/1.0)',
      tcUrl: this.target.tcUrl,
    });
  }

  private messages(data: Buffer): void {
    let messages: RtmpMessage[];
    try { messages = this.reader.push(data); }
    catch (error) { this.fail(error instanceof RtmpError ? error : new RtmpError('protocol', String((error as Error).message))); return; }
    for (const m of messages) {
      if (this.phase === 'closed') return;
      this.message(m);
    }
    if (this.received - this.acked >= this.windowAck) {
      this.acked = this.received;
      const ack = Buffer.alloc(4); ack.writeUInt32BE(this.received >>> 0);
      this.control(MSG_ACK, ack);
    }
  }

  private message(m: RtmpMessage): void {
    switch (m.type) {
      case MSG_WINDOW_ACK_SIZE:
        if (m.body.length >= 4) this.windowAck = Math.max(1, m.body.readUInt32BE(0));
        return;
      case MSG_SET_PEER_BANDWIDTH: {
        if (m.body.length < 4) return;
        const size = Buffer.alloc(4); size.writeUInt32BE(m.body.readUInt32BE(0));
        this.control(MSG_WINDOW_ACK_SIZE, size);
        return;
      }
      case MSG_USER_CONTROL:
        // Ping request (6) → ping response (7) with the same timestamp, or the server drops us.
        if (m.body.length >= 6 && m.body.readUInt16BE(0) === 6) {
          const pong = Buffer.alloc(6); pong.writeUInt16BE(7, 0); m.body.copy(pong, 2, 2, 6);
          this.control(MSG_USER_CONTROL, pong);
        }
        return;
      case MSG_COMMAND_AMF0: {
        let values: AmfValue[];
        try { values = decodeAmf0(m.body); }
        catch {
          // During the handshake an unreadable answer means this is not an RTMP server we can talk to:
          // say so now instead of waiting for the connect timeout. Once live, an odd message is ignored.
          if (this.phase !== 'publishing') this.fail(new RtmpError('protocol', 'The server sent a reply that is not valid RTMP'));
          return;
        }
        this.onCommand(values);
        return;
      }
      default:
    }
  }

  private onCommand(values: AmfValue[]): void {
    const [name, tx, , info] = values;
    if (name === '_result' && tx === TX_CONNECT && this.phase === 'connect') {
      this.phase = 'create';
      this.command(0, 'releaseStream', TX_RELEASE, null, this.target.stream);
      this.command(0, 'FCPublish', TX_FCPUBLISH, null, this.target.stream);
      this.command(0, 'createStream', TX_CREATE, null);
      return;
    }
    if (name === '_error' && tx === TX_CONNECT) { this.fail(statusError(info, 'The server refused the connection')); return; }
    if (name === '_result' && tx === TX_CREATE && this.phase === 'create') {
      this.streamId = typeof info === 'number' ? info : 1;
      this.phase = 'publish';
      this.command(this.streamId, 'publish', TX_PUBLISH, null, this.target.stream, 'live');
      return;
    }
    if (name === '_error' && (tx === TX_CREATE || tx === TX_PUBLISH)) { this.fail(statusError(info, 'The server refused the stream')); return; }
    if (name === 'onStatus') {
      const o = info && typeof info === 'object' && !Array.isArray(info) ? info : {};
      const code = typeof o.code === 'string' ? o.code : '';
      if (code === 'NetStream.Publish.Start' && this.phase === 'publish') {
        this.phase = 'publishing';
        this.emit('publishing');
        return;
      }
      if (o.level === 'error' || /BadName|Failed|Denied|Rejected/.test(code)) this.fail(statusError(info, 'The server refused the stream'));
      return;
    }
    if (name === 'close') this.fail(new RtmpError('network', 'The server ended the connection'));
  }

  private fail(error: RtmpError): void {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    this.clearStall();
    try { this.socket?.destroy(); } catch { /* gone */ }
    this.emit('error', error);
  }
}
