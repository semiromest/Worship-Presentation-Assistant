/**
 * AMF0, the value encoding of RTMP commands (connect, publish, onStatus …) and stream metadata.
 * Only the types RTMP servers actually send: number, boolean, string, object, null, undefined,
 * ECMA array, strict array, date and long string.
 */

export type AmfValue = number | boolean | string | null | undefined | AmfValue[] | { [key: string]: AmfValue };

const NUMBER = 0x00, BOOLEAN = 0x01, STRING = 0x02, OBJECT = 0x03, NULL = 0x05, UNDEFINED = 0x06,
  ECMA_ARRAY = 0x08, OBJECT_END = 0x09, STRICT_ARRAY = 0x0a, DATE = 0x0b, LONG_STRING = 0x0c;

function utf8(text: string, long = false): Buffer {
  const body = Buffer.from(text, 'utf8');
  const size = Buffer.alloc(long ? 4 : 2);
  if (long) size.writeUInt32BE(body.length); else size.writeUInt16BE(body.length);
  return Buffer.concat([size, body]);
}

function properties(value: { [key: string]: AmfValue }): Buffer[] {
  const parts: Buffer[] = [];
  for (const [key, v] of Object.entries(value)) {
    if (v === undefined) continue;
    parts.push(utf8(key), encodeValue(v));
  }
  parts.push(Buffer.from([0, 0, OBJECT_END]));
  return parts;
}

function encodeValue(value: AmfValue): Buffer {
  if (value === null) return Buffer.from([NULL]);
  if (value === undefined) return Buffer.from([UNDEFINED]);
  if (typeof value === 'number') { const b = Buffer.alloc(9); b[0] = NUMBER; b.writeDoubleBE(value, 1); return b; }
  if (typeof value === 'boolean') return Buffer.from([BOOLEAN, value ? 1 : 0]);
  if (typeof value === 'string') {
    const long = Buffer.byteLength(value) > 0xffff;
    return Buffer.concat([Buffer.from([long ? LONG_STRING : STRING]), utf8(value, long)]);
  }
  if (Array.isArray(value)) {
    const head = Buffer.alloc(5); head[0] = STRICT_ARRAY; head.writeUInt32BE(value.length, 1);
    return Buffer.concat([head, ...value.map(encodeValue)]);
  }
  return Buffer.concat([Buffer.from([OBJECT]), ...properties(value)]);
}

export function encodeAmf0(...values: AmfValue[]): Buffer {
  return Buffer.concat(values.map(encodeValue));
}

class Reader {
  offset = 0;
  constructor(readonly buffer: Buffer) {}
  need(n: number): void { if (this.offset + n > this.buffer.length) throw new Error('AMF0: truncated'); }
  u8(): number { this.need(1); return this.buffer[this.offset++]; }
  u16(): number { this.need(2); const v = this.buffer.readUInt16BE(this.offset); this.offset += 2; return v; }
  u32(): number { this.need(4); const v = this.buffer.readUInt32BE(this.offset); this.offset += 4; return v; }
  text(n: number): string { this.need(n); const v = this.buffer.toString('utf8', this.offset, this.offset + n); this.offset += n; return v; }
}

function readProperties(r: Reader, depth: number): { [key: string]: AmfValue } {
  const out: { [key: string]: AmfValue } = {};
  for (;;) {
    const key = r.text(r.u16());
    if (key === '' && r.buffer[r.offset] === OBJECT_END) { r.offset++; return out; }
    out[key] = readValue(r, depth + 1);
  }
}

function readValue(r: Reader, depth: number): AmfValue {
  if (depth > 32) throw new Error('AMF0: too deep');
  const type = r.u8();
  switch (type) {
    case NUMBER: { r.need(8); const v = r.buffer.readDoubleBE(r.offset); r.offset += 8; return v; }
    case BOOLEAN: return r.u8() !== 0;
    case STRING: return r.text(r.u16());
    case LONG_STRING: return r.text(r.u32());
    case OBJECT: return readProperties(r, depth);
    case ECMA_ARRAY: r.u32(); return readProperties(r, depth);
    case NULL: return null;
    case UNDEFINED: return undefined;
    case STRICT_ARRAY: {
      const n = r.u32();
      if (n > 65536) throw new Error('AMF0: array too long');
      const out: AmfValue[] = [];
      for (let i = 0; i < n; i++) out.push(readValue(r, depth + 1));
      return out;
    }
    case DATE: { r.need(10); const v = r.buffer.readDoubleBE(r.offset); r.offset += 10; return v; }
    default: throw new Error(`AMF0: unsupported type ${type}`);
  }
}

/** Every value in `buffer`, in order. */
export function decodeAmf0(buffer: Buffer): AmfValue[] {
  const r = new Reader(buffer);
  const out: AmfValue[] = [];
  while (r.offset < buffer.length) out.push(readValue(r, 0));
  return out;
}
