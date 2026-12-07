/**
 * Phone cameras (the Kadraj Android app) as studio sources.
 *
 * The phone encodes H.264/HEVC in hardware and serves it over one TCP connection ("Kadraj Link"):
 * a few Mbit/s instead of the ~100 Mbit/s of full NDI, so it stays smooth on ordinary Wi-Fi. Main
 * finds phones with mDNS (`_kadraj._tcp`), holds the connections and forwards the compressed
 * packets to the windows that show them; each window decodes with WebCodecs (hardware decoder).
 *
 * Wire format, every message: 16-byte big-endian header + payload
 *   u8 magic 'K' · u8 type · u8 flags (bit0 keyframe) · u8 reserved · u32 length · i64 pts (µs)
 *   types: 1 hello (JSON) · 2 video (Annex-B access unit, keyframes carry SPS/PPS)
 *          3 audio (48 kHz s16le) · 4 stats (JSON) · 16 control (JSON, receiver → phone)
 */

export const PHONE_PORT = 5970;
export const PHONE_SERVICE = '_kadraj._tcp.local';
/** Value of StudioAudio.ndiSource when the studio sound comes from a phone. */
export const PHONE_AUDIO_PREFIX = 'phone:';

export interface PhoneSourceInfo {
  /** "Kadraj (Redmi 13)" */
  name: string;
  host: string;
  port: number;
}

export interface PhoneStatus {
  connected: boolean;
  width: number;
  height: number;
  /** Video frames per second arriving. */
  fps: number;
  /** Arriving bit rate, kbit/s. */
  kbps: number;
  codec: 'h264' | 'hevc' | '';
  audio: boolean;
  /** From the phone's own report, when it sends one. */
  batteryLevel: number | null;
  batteryTemp: number | null;
  thermal: number | null;
  error: string | null;
}

export interface PhoneLinkState {
  discovering: boolean;
  /** Found on the network or added by address. */
  sources: PhoneSourceInfo[];
  /** By phoneKey, for phones with an open connection. */
  statuses: Record<string, PhoneStatus>;
}

export type PhoneVideoTarget = 'studio' | 'control' | 'slides';

/** One compressed access unit, as main forwards it to a window. */
export interface PhoneVideoMessage {
  key: string;
  codec: 'h264' | 'hevc';
  width: number;
  height: number;
  keyframe: boolean;
  /** Microseconds, phone clock. */
  pts: number;
  data: Uint8Array;
}

export const phoneKey = (source: Pick<PhoneSourceInfo, 'host' | 'port'>): string => `${source.host}:${source.port}`;
export const phoneAudioId = (source: Pick<PhoneSourceInfo, 'host' | 'port'>): string => PHONE_AUDIO_PREFIX + phoneKey(source);

const HOST = /^[\w.:-]{1,253}$/;

export function normalizePhoneSource(value: unknown): PhoneSourceInfo | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const host = typeof v.host === 'string' ? v.host.trim() : '';
  const port = typeof v.port === 'number' && Number.isInteger(v.port) && v.port > 0 && v.port < 65536 ? v.port : PHONE_PORT;
  if (!HOST.test(host)) return undefined;
  const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 120) : host;
  return { name, host, port };
}

/** "192.168.1.20", "192.168.1.20:5970" or "phone.local" → source, or null when it is not an address. */
export function parsePhoneAddress(text: string): PhoneSourceInfo | null {
  const t = text.trim();
  const match = /^([\w.-]+)(?::(\d{1,5}))?$/.exec(t);
  if (!match) return null;
  const port = match[2] ? Number(match[2]) : PHONE_PORT;
  if (port < 1 || port > 65535) return null;
  return { name: match[1], host: match[1], port };
}

// ─── Link framing ────────────────────────────────────────────────────────────

export const LINK_MAGIC = 0x4b;
export const LINK_HELLO = 1;
export const LINK_VIDEO = 2;
export const LINK_AUDIO = 3;
export const LINK_STATS = 4;
export const LINK_CONTROL = 16;
export const LINK_FLAG_KEY = 1;
/** Larger than any sane access unit; a corrupt length closes the connection. */
export const LINK_MAX_PAYLOAD = 8 * 1024 * 1024;

export interface LinkPacket { type: number; flags: number; pts: number; payload: Uint8Array }

/** Reassembles packets from TCP chunks. Throws on a corrupt stream. */
export class LinkParser {
  private buffer = new Uint8Array(0);
  private length = 0;

  push(chunk: Uint8Array): LinkPacket[] {
    this.append(chunk);
    const out: LinkPacket[] = [];
    let offset = 0;
    const view = new DataView(this.buffer.buffer, this.buffer.byteOffset, this.length);
    while (this.length - offset >= 16) {
      if (this.buffer[offset] !== LINK_MAGIC) throw new Error('Kadraj link: bad magic');
      const size = view.getUint32(offset + 4);
      if (size > LINK_MAX_PAYLOAD) throw new Error(`Kadraj link: packet too large (${size})`);
      if (this.length - offset < 16 + size) break;
      out.push({
        type: this.buffer[offset + 1],
        flags: this.buffer[offset + 2],
        pts: Number(view.getBigInt64(offset + 8)),
        // A copy: the packet outlives this buffer, which is reused.
        payload: this.buffer.slice(offset + 16, offset + 16 + size),
      });
      offset += 16 + size;
    }
    if (offset > 0) {
      this.buffer.copyWithin(0, offset, this.length);
      this.length -= offset;
    }
    return out;
  }

  private append(chunk: Uint8Array): void {
    const need = this.length + chunk.byteLength;
    if (need > this.buffer.byteLength) {
      const next = new Uint8Array(Math.max(need, this.buffer.byteLength * 2, 64 * 1024));
      next.set(this.buffer.subarray(0, this.length));
      this.buffer = next;
    }
    this.buffer.set(chunk, this.length);
    this.length = need;
  }
}

export function encodeLinkPacket(type: number, payload: Uint8Array, flags = 0, pts = 0): Uint8Array {
  const out = new Uint8Array(16 + payload.byteLength);
  const view = new DataView(out.buffer);
  out[0] = LINK_MAGIC; out[1] = type; out[2] = flags;
  view.setUint32(4, payload.byteLength);
  view.setBigInt64(8, BigInt(Math.round(pts)));
  out.set(payload, 16);
  return out;
}

export const encodeLinkControl = (command: Record<string, unknown>): Uint8Array =>
  encodeLinkPacket(LINK_CONTROL, new TextEncoder().encode(JSON.stringify(command)));

/** 48 kHz mono s16le → planar stereo float32 (L block then R block), the studio mixer's format. */
export function pcm16MonoToPlanarStereo(pcm: Uint8Array, gain = 1): Float32Array {
  const frames = pcm.byteLength >> 1;
  const out = new Float32Array(frames * 2);
  const view = new DataView(pcm.buffer, pcm.byteOffset, frames * 2);
  for (let i = 0; i < frames; i++) {
    const v = (view.getInt16(i * 2, true) / 32768) * gain;
    out[i] = v;
    out[frames + i] = v;
  }
  return out;
}

// ─── WebCodecs codec string ─────────────────────────────────────────────────

/** Position of the first NAL unit's header byte after an Annex-B start code, or -1. */
function nalStarts(data: Uint8Array): number[] {
  const starts: number[] = [];
  for (let i = 0; i + 3 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0) {
      if (data[i + 2] === 1) { starts.push(i + 3); i += 2; } else if (data[i + 2] === 0 && data[i + 3] === 1) { starts.push(i + 4); i += 3; }
    }
  }
  return starts;
}

const hex2 = (n: number) => n.toString(16).padStart(2, '0');

/**
 * The codec string VideoDecoder.configure wants, read from the keyframe's own parameter sets
 * ("avc1.640029"). HEVC uses a generic Main-profile string, which Chromium accepts for any level.
 */
export function webCodecsCodec(codec: 'h264' | 'hevc', keyframe: Uint8Array): string {
  if (codec === 'hevc') return 'hev1.1.6.L153.B0';
  for (const start of nalStarts(keyframe)) {
    if ((keyframe[start] & 0x1f) === 7 && start + 3 < keyframe.length) {
      return `avc1.${hex2(keyframe[start + 1])}${hex2(keyframe[start + 2])}${hex2(keyframe[start + 3])}`;
    }
  }
  return 'avc1.640028';
}

// ─── mDNS (just enough to find _kadraj._tcp) ────────────────────────────────

/**
 * A one-shot PTR query. Sent from an ordinary (non-5353) port, so responders answer with a unicast
 * reply to that port (RFC 6762 §6.7): no need to share port 5353 with the system's own responder.
 */
export function buildMdnsQuery(name = PHONE_SERVICE): Uint8Array {
  const labels = name.split('.').filter(Boolean);
  const bytes: number[] = [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
  for (const label of labels) {
    const encoded = new TextEncoder().encode(label);
    bytes.push(encoded.length, ...encoded);
  }
  bytes.push(0, 0, 12, 0x80, 1); // type PTR, class IN with the unicast-response bit
  return Uint8Array.from(bytes);
}

function readName(buf: Uint8Array, offset: number): [string, number] {
  const labels: string[] = [];
  let pos = offset;
  let end = -1;
  for (let guard = 0; guard < 64; guard++) {
    if (pos >= buf.length) throw new Error('mDNS: name past end');
    const len = buf[pos];
    if (len === 0) { pos++; break; }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= buf.length) throw new Error('mDNS: bad pointer');
      if (end < 0) end = pos + 2;
      pos = ((len & 0x3f) << 8) | buf[pos + 1];
      continue;
    }
    if (pos + 1 + len > buf.length) throw new Error('mDNS: label past end');
    labels.push(new TextDecoder().decode(buf.subarray(pos + 1, pos + 1 + len)));
    pos += 1 + len;
  }
  return [labels.join('.'), end >= 0 ? end : pos];
}

export interface MdnsService { instance: string; name: string; port: number; target: string; address: string | null }

/** Services of `service` announced in a response, with their port and (when included) IPv4 address. */
export function parseMdnsResponse(buf: Uint8Array, service = PHONE_SERVICE): MdnsService[] {
  if (buf.length < 12) return [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (!(view.getUint16(2) & 0x8000)) return []; // a query, not a response
  const qd = view.getUint16(4);
  const records = view.getUint16(6) + view.getUint16(8) + view.getUint16(10);
  let pos = 12;
  try {
    for (let i = 0; i < qd; i++) { pos = readName(buf, pos)[1] + 4; }
    const ptr: string[] = [];
    const srv = new Map<string, { port: number; target: string }>();
    const a = new Map<string, string>();
    for (let i = 0; i < records && pos + 10 <= buf.length; i++) {
      const [name, next] = readName(buf, pos);
      pos = next;
      const type = view.getUint16(pos);
      const len = view.getUint16(pos + 8);
      const data = pos + 10;
      if (data + len > buf.length) break;
      const lower = name.toLowerCase();
      if (type === 12 && lower === service.toLowerCase()) ptr.push(readName(buf, data)[0]);
      else if (type === 33 && len >= 7) srv.set(lower, { port: view.getUint16(data + 4), target: readName(buf, data + 6)[0].toLowerCase() });
      else if (type === 1 && len === 4) a.set(lower, `${buf[data]}.${buf[data + 1]}.${buf[data + 2]}.${buf[data + 3]}`);
      pos = data + len;
    }
    const suffix = `.${service}`.toLowerCase();
    return ptr.map((instance) => {
      const record = srv.get(instance.toLowerCase());
      const name = instance.toLowerCase().endsWith(suffix) ? instance.slice(0, instance.length - suffix.length) : instance;
      return {
        instance,
        name,
        port: record?.port ?? PHONE_PORT,
        target: record?.target ?? '',
        address: record ? a.get(record.target) ?? null : null,
      };
    });
  } catch {
    return [];
  }
}
