/**
 * Fans one FLV stream (the encoder's output) out to several destinations that may join late or
 * reconnect at any time. Each subscriber gets a stream of its own that a server can take from the
 * start: the FLV header, metadata and codec configuration first, then tags from the next keyframe on,
 * with timestamps rebased to start at 0.
 *
 * FLV: 9-byte header + PreviousTagSize0, then tags of [type 1][size 3][timestamp 3][timestamp ext 1]
 * [stream id 3][body][PreviousTagSize 4]. Video body byte 0: frame type << 4 | codec (7 = AVC), byte 1:
 * AVCPacketType (0 = sequence header). Audio body byte 0: format << 4 | … (10 = AAC), byte 1: 0 = config.
 */

export const FLV_AUDIO = 8;
export const FLV_VIDEO = 9;
export const FLV_SCRIPT = 18;

export interface FlvTag {
  type: number;
  timestamp: number;
  /** The whole tag: 11-byte header, body and the 4-byte PreviousTagSize. */
  raw: Buffer;
}

const isVideoConfig = (tag: FlvTag) => tag.type === FLV_VIDEO && tag.raw.length > 13 && (tag.raw[11] & 0x0f) === 7 && tag.raw[12] === 0;
const isAudioConfig = (tag: FlvTag) => tag.type === FLV_AUDIO && tag.raw.length > 13 && tag.raw[11] >> 4 === 10 && tag.raw[12] === 0;
export const isKeyframe = (tag: FlvTag) => tag.type === FLV_VIDEO && tag.raw.length > 13 && tag.raw[11] >> 4 === 1 && tag.raw[12] === 1;

/** Copy of `tag` with another timestamp. */
export function withTimestamp(tag: FlvTag, timestamp: number): Buffer {
  const out = Buffer.from(tag.raw);
  const ts = Math.max(0, Math.floor(timestamp)) >>> 0;
  out[4] = (ts >> 16) & 0xff;
  out[5] = (ts >> 8) & 0xff;
  out[6] = ts & 0xff;
  out[7] = (ts >>> 24) & 0xff;
  return out;
}

/** Splits an FLV byte stream into its header and tags, across arbitrary chunk boundaries. */
export class FlvParser {
  header: Buffer | null = null;
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): FlvTag[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    const tags: FlvTag[] = [];
    let offset = 0;
    if (!this.header) {
      if (this.buffer.length < 13) return tags;
      if (this.buffer.toString('latin1', 0, 3) !== 'FLV') throw new Error('Not an FLV stream');
      const size = this.buffer.readUInt32BE(5);
      if (size < 9 || size > 1024) throw new Error('Bad FLV header');
      if (this.buffer.length < size + 4) return tags;
      // Keep the header itself and a zero PreviousTagSize0.
      this.header = Buffer.concat([this.buffer.subarray(0, size), Buffer.alloc(4)]);
      offset = size + 4;
    }
    while (this.buffer.length - offset >= 11) {
      const size = this.buffer.readUIntBE(offset + 1, 3);
      const total = 11 + size + 4;
      if (this.buffer.length - offset < total) break;
      const type = this.buffer[offset] & 0x1f;
      const timestamp = (this.buffer.readUIntBE(offset + 4, 3) | (this.buffer[offset + 7] << 24)) >>> 0;
      tags.push({ type, timestamp, raw: Buffer.from(this.buffer.subarray(offset, offset + total)) });
      offset += total;
    }
    this.buffer = offset >= this.buffer.length ? Buffer.alloc(0) : Buffer.from(this.buffer.subarray(offset));
    return tags;
  }
}

export interface FlvSink {
  /** Writes bytes; the relay does not wait for it. */
  write(data: Buffer): void;
  /** Too much is queued (a slow server): tags are dropped until it drains, then resume at a keyframe. */
  busy(): boolean;
}

export interface FlvSubscription {
  close(): void;
  /** Bytes handed to the sink. */
  readonly bytes: number;
  /** Tags dropped because the sink was busy. */
  readonly dropped: number;
  /** Has started (header and first keyframe sent). */
  readonly flowing: boolean;
}

class Subscriber implements FlvSubscription {
  bytes = 0;
  dropped = 0;
  flowing = false;
  /** Waiting for a keyframe after dropping tags. */
  resync = false;
  base = 0;
  closed = false;

  constructor(readonly sink: FlvSink, private readonly onClose: (s: Subscriber) => void) {}

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose(this);
  }

  send(data: Buffer): void {
    this.bytes += data.length;
    this.sink.write(data);
  }
}

export class FlvRelay {
  private readonly parser = new FlvParser();
  private metadata: FlvTag | null = null;
  private videoConfig: FlvTag | null = null;
  private audioConfig: FlvTag | null = null;
  private readonly subscribers = new Set<Subscriber>();

  /** Feeds encoder output. */
  push(chunk: Buffer): void {
    for (const tag of this.parser.push(chunk)) this.tag(tag);
  }

  subscribe(sink: FlvSink): FlvSubscription {
    const sub = new Subscriber(sink, (s) => this.subscribers.delete(s));
    this.subscribers.add(sub);
    return sub;
  }

  get subscriberCount(): number { return this.subscribers.size; }

  private tag(tag: FlvTag): void {
    if (tag.type === FLV_SCRIPT) { if (!this.metadata) this.metadata = tag; return; }
    if (isVideoConfig(tag)) { this.videoConfig = tag; return; }
    if (isAudioConfig(tag)) { this.audioConfig = tag; return; }
    const key = isKeyframe(tag);
    for (const sub of this.subscribers) {
      if (!sub.flowing) {
        if (!key || !this.parser.header || !this.videoConfig) continue;
        sub.flowing = true;
        sub.base = tag.timestamp;
        sub.send(this.parser.header);
        if (this.metadata) sub.send(withTimestamp(this.metadata, 0));
        sub.send(withTimestamp(this.videoConfig, 0));
        if (this.audioConfig) sub.send(withTimestamp(this.audioConfig, 0));
        sub.send(withTimestamp(tag, 0));
        continue;
      }
      if (sub.resync) {
        if (!key || sub.sink.busy()) { sub.dropped++; continue; }
        sub.resync = false;
      } else if (sub.sink.busy()) {
        sub.resync = true;
        sub.dropped++;
        continue;
      }
      const ts = tag.timestamp - sub.base;
      // Audio interleaved just before the first keyframe would go negative: not needed.
      if (ts < 0) continue;
      sub.send(withTimestamp(tag, ts));
    }
  }
}
