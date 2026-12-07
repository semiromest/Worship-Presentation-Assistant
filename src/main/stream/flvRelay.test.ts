import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLV_AUDIO, FLV_SCRIPT, FLV_VIDEO, FlvParser, FlvRelay } from './flvRelay';

const header = Buffer.concat([Buffer.from('FLV'), Buffer.from([1, 5, 0, 0, 0, 9]), Buffer.alloc(4)]);

function tag(type: number, ts: number, body: number[]): Buffer {
  const b = Buffer.from(body);
  const out = Buffer.alloc(11 + b.length + 4);
  out[0] = type;
  out.writeUIntBE(b.length, 1, 3);
  out.writeUIntBE(ts & 0xffffff, 4, 3);
  out[7] = (ts >>> 24) & 0xff;
  b.copy(out, 11);
  out.writeUInt32BE(11 + b.length, 11 + b.length);
  return out;
}
const meta = tag(FLV_SCRIPT, 0, [2, 0, 10]);
const avcConfig = tag(FLV_VIDEO, 0, [0x17, 0, 0, 0, 0, 1]);
const aacConfig = tag(FLV_AUDIO, 0, [0xaf, 0, 0x11, 0x90]);
const key = (ts: number) => tag(FLV_VIDEO, ts, [0x17, 1, 0, 0, 0, 9]);
const inter = (ts: number) => tag(FLV_VIDEO, ts, [0x27, 1, 0, 0, 0, 8]);
const sound = (ts: number) => tag(FLV_AUDIO, ts, [0xaf, 1, 7]);

/** Reads back the timestamps and kinds a sink received. */
function read(chunks: Buffer[]) {
  const p = new FlvParser();
  const tags = p.push(Buffer.concat(chunks));
  return { header: p.header, tags: tags.map((t) => `${t.type === FLV_VIDEO ? (t.raw[11] >> 4 === 1 ? (t.raw[12] === 0 ? 'vcfg' : 'K') : 'v') : t.type === FLV_AUDIO ? (t.raw[12] === 0 ? 'acfg' : 'a') : 'meta'}@${t.timestamp}`) };
}

test('parser handles tags split across chunks, including large timestamps', () => {
  const stream = Buffer.concat([header, meta, avcConfig, key(0x01020304)]);
  const p = new FlvParser();
  const tags = [...p.push(stream.subarray(0, 7)), ...p.push(stream.subarray(7, 30)), ...p.push(stream.subarray(30))];
  assert.equal(tags.length, 3);
  assert.equal(tags[2].timestamp, 0x01020304);
  assert.equal(p.header?.length, 13);
});

test('a subscriber starts at a keyframe with header and configs, timestamps from 0', () => {
  const relay = new FlvRelay();
  relay.push(Buffer.concat([header, meta, avcConfig, aacConfig, key(0), sound(10), inter(33)]));
  const out: Buffer[] = [];
  relay.subscribe({ write: (d) => out.push(d), busy: () => false });
  relay.push(Buffer.concat([sound(1990), inter(1980), key(2000), sound(2010), inter(2033)]));
  const got = read(out);
  assert.ok(got.header);
  assert.deepEqual(got.tags, ['meta@0', 'vcfg@0', 'acfg@0', 'K@0', 'a@10', 'v@33']);
});

test('a busy sink drops until it drains, then resumes at the next keyframe', () => {
  const relay = new FlvRelay();
  relay.push(Buffer.concat([header, meta, avcConfig, aacConfig]));
  const out: Buffer[] = [];
  let busy = false;
  const sub = relay.subscribe({ write: (d) => out.push(d), busy: () => busy });
  relay.push(Buffer.concat([key(0), inter(33)]));
  busy = true;
  relay.push(Buffer.concat([inter(66), sound(70)]));
  busy = false;
  relay.push(Buffer.concat([inter(99), key(2000), inter(2033)]));
  assert.deepEqual(read(out).tags, ['meta@0', 'vcfg@0', 'acfg@0', 'K@0', 'v@33', 'K@2000', 'v@2033']);
  assert.equal(sub.dropped, 3);
});

test('closed subscribers get nothing more', () => {
  const relay = new FlvRelay();
  const out: Buffer[] = [];
  const sub = relay.subscribe({ write: (d) => out.push(d), busy: () => false });
  sub.close();
  relay.push(Buffer.concat([header, avcConfig, key(0)]));
  assert.equal(out.length, 0);
  assert.equal(relay.subscriberCount, 0);
});

test('rejects a stream that is not FLV', () => {
  assert.throws(() => new FlvParser().push(Buffer.from('NOTFLV-NOTFLV-NOTFLV')), /Not an FLV/);
});
