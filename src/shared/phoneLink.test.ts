import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LINK_AUDIO, LINK_CONTROL, LINK_FLAG_KEY, LINK_MAX_PAYLOAD, LINK_VIDEO, LinkParser, PHONE_PORT, PHONE_SERVICE,
  buildMdnsQuery, encodeLinkControl, encodeLinkPacket, normalizePhoneSource, parseMdnsResponse, parsePhoneAddress,
  pcm16MonoToPlanarStereo, phoneAudioId, phoneKey, webCodecsCodec,
} from './phoneLink';
import { createStudioLayer, normalizeStudioScene, studioNdiNeeds, studioPhoneNeeds, DEFAULT_STUDIO_SCENE } from './ndiStudio';

const bytes = (...values: number[]) => Uint8Array.from(values);

test('LinkParser reassembles packets split across chunks and joined in one', () => {
  const a = encodeLinkPacket(LINK_VIDEO, bytes(1, 2, 3), LINK_FLAG_KEY, 1_000_000);
  const b = encodeLinkPacket(LINK_AUDIO, bytes(9, 9), 0, 1_010_000);
  const all = new Uint8Array(a.length + b.length);
  all.set(a); all.set(b, a.length);

  const parser = new LinkParser();
  assert.deepEqual(parser.push(all.subarray(0, 5)), []);
  assert.deepEqual(parser.push(all.subarray(5, 18)), []);
  const out = parser.push(all.subarray(18));
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { type: LINK_VIDEO, flags: LINK_FLAG_KEY, pts: 1_000_000, payload: bytes(1, 2, 3) });
  assert.deepEqual(out[1], { type: LINK_AUDIO, flags: 0, pts: 1_010_000, payload: bytes(9, 9) });
});

test('LinkParser payloads survive later pushes (they are copies)', () => {
  const parser = new LinkParser();
  const [first] = parser.push(encodeLinkPacket(LINK_VIDEO, bytes(7, 7, 7)));
  parser.push(encodeLinkPacket(LINK_VIDEO, bytes(1, 1, 1)));
  assert.deepEqual(first.payload, bytes(7, 7, 7));
});

test('LinkParser rejects a corrupt stream', () => {
  assert.throws(() => new LinkParser().push(new Uint8Array(16)), /bad magic/);
  const huge = encodeLinkPacket(LINK_VIDEO, new Uint8Array(0));
  new DataView(huge.buffer).setUint32(4, LINK_MAX_PAYLOAD + 1);
  assert.throws(() => new LinkParser().push(huge), /too large/);
});

test('control packets carry JSON', () => {
  const [packet] = new LinkParser().push(encodeLinkControl({ cmd: 'keyframe' }));
  assert.equal(packet.type, LINK_CONTROL);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(packet.payload)), { cmd: 'keyframe' });
});

test('mono s16 becomes planar stereo float', () => {
  const pcm = new Uint8Array(4);
  new DataView(pcm.buffer).setInt16(0, 16384, true);
  new DataView(pcm.buffer).setInt16(2, -32768, true);
  assert.deepEqual([...pcm16MonoToPlanarStereo(pcm)], [0.5, -1, 0.5, -1]);
  assert.deepEqual([...pcm16MonoToPlanarStereo(pcm, 0.5)], [0.25, -0.5, 0.25, -0.5]);
});

test('codec string comes from the SPS', () => {
  // start code, SPS NAL (0x67) High profile 0x64, constraints 0x00, level 0x29 (4.1)
  const keyframe = bytes(0, 0, 0, 1, 0x67, 0x64, 0x00, 0x29, 0xac, 0, 0, 1, 0x68, 0xee);
  assert.equal(webCodecsCodec('h264', keyframe), 'avc1.640029');
  assert.equal(webCodecsCodec('h264', bytes(0, 0, 1, 0x65, 0x88)), 'avc1.640028');
  assert.match(webCodecsCodec('hevc', keyframe), /^hev1\./);
});

test('addresses parse and normalize', () => {
  assert.deepEqual(parsePhoneAddress(' 192.168.1.20 '), { name: '192.168.1.20', host: '192.168.1.20', port: PHONE_PORT });
  assert.deepEqual(parsePhoneAddress('phone.local:6000'), { name: 'phone.local', host: 'phone.local', port: 6000 });
  assert.equal(parsePhoneAddress('http://x'), null);
  assert.equal(parsePhoneAddress('a:70000'), null);
  assert.equal(normalizePhoneSource({ host: 'bad host' }), undefined);
  assert.deepEqual(normalizePhoneSource({ host: '10.0.0.2', port: 'x' }), { name: '10.0.0.2', host: '10.0.0.2', port: PHONE_PORT });
  assert.equal(phoneKey({ host: '10.0.0.2', port: 5970 }), '10.0.0.2:5970');
  assert.equal(phoneAudioId({ host: '10.0.0.2', port: 5970 }), 'phone:10.0.0.2:5970');
});

/** A response like Android's NsdManager sends: PTR + SRV + A, names compressed. */
function mdnsResponse(): Uint8Array {
  const out: number[] = [0, 0, 0x84, 0, 0, 0, 0, 3, 0, 0, 0, 0];
  const name = (labels: string[]) => { for (const l of labels) { const e = new TextEncoder().encode(l); out.push(e.length, ...e); } out.push(0); };
  const u16 = (n: number) => out.push(n >> 8, n & 0xff);
  const serviceAt = out.length;
  name(['_kadraj', '_tcp', 'local']);
  u16(12); u16(1); out.push(0, 0, 0, 120);
  const instanceAt = out.length + 2;
  const label = new TextEncoder().encode('Kadraj (Redmi 13)');
  u16(label.length + 3); out.push(label.length, ...label, 0xc0, serviceAt);
  out.push(0xc0, instanceAt); u16(33); u16(0x8001); out.push(0, 0, 0, 120);
  const host = new TextEncoder().encode('redmi');
  u16(6 + host.length + 3); u16(0); u16(0); u16(5970);
  const hostAt = out.length;
  out.push(host.length, ...host, 0xc0, serviceAt + 13); // "redmi.local"
  out.push(0xc0, hostAt); u16(1); u16(0x8001); out.push(0, 0, 0, 120); u16(4); out.push(192, 168, 1, 100);
  return Uint8Array.from(out);
}

test('mDNS: query asks for a unicast PTR answer, response gives name, port and address', () => {
  const query = buildMdnsQuery();
  assert.equal(new DataView(query.buffer).getUint16(4), 1);
  assert.deepEqual([...query.subarray(-4)], [0, 12, 0x80, 1]);
  assert.deepEqual(parseMdnsResponse(query), []);

  const [service] = parseMdnsResponse(mdnsResponse());
  assert.equal(service.name, 'Kadraj (Redmi 13)');
  assert.equal(service.instance, `Kadraj (Redmi 13).${PHONE_SERVICE}`);
  assert.equal(service.port, 5970);
  assert.equal(service.target, 'redmi.local');
  assert.equal(service.address, '192.168.1.100');
  assert.deepEqual(parseMdnsResponse(mdnsResponse().subarray(0, 40)), []);
});

test('phone layers survive normalization and drive the studio needs', () => {
  const phone = { name: 'Kadraj', host: '192.168.1.100', port: 5970 };
  const layer = createStudioLayer('phone', { phone });
  const scene = normalizeStudioScene({
    ...DEFAULT_STUDIO_SCENE,
    layers: [layer, { ...createStudioLayer('phone', { phone }), id: 'twin' }, { ...createStudioLayer('phone', { phone: { ...phone, port: 1 } }), visible: false }],
    audio: { ...DEFAULT_STUDIO_SCENE.audio, ndiSource: 'phone:192.168.1.100:5970' },
  });
  assert.equal(scene.layers[0].kind, 'phone');
  assert.deepEqual(scene.layers[0].phone, phone);
  assert.deepEqual(studioPhoneNeeds(scene), { video: [phone], audio: '192.168.1.100:5970' });
  assert.equal(studioNdiNeeds(scene).audio, null);
});
