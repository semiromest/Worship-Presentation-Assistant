import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Destination } from './destination';
import { FLV_AUDIO, FLV_SCRIPT, FLV_VIDEO, FlvRelay } from './flvRelay';
import { RtmpError } from './rtmpClient';
import type { LiveDestinationStatus } from '../../shared/liveStream';

class FakePublisher extends EventEmitter {
  started = false;
  closed = false;
  queued = 0;
  bytesWritten = 0;
  tags: string[] = [];
  constructor(public server: string, public key: string) { super(); }
  start() { this.started = true; }
  close() { this.closed = true; this.emit('close'); }
  sendTag(type: number, timestamp: number, body: Buffer) { this.tags.push(`${type}@${timestamp}:${body.length}`); this.bytesWritten += body.length; }
}

const header = Buffer.concat([Buffer.from('FLV'), Buffer.from([1, 5, 0, 0, 0, 9]), Buffer.alloc(4)]);
function tag(type: number, ts: number, body: number[]): Buffer {
  const b = Buffer.from(body);
  const out = Buffer.alloc(11 + b.length + 4);
  out[0] = type;
  out.writeUIntBE(b.length, 1, 3);
  out.writeUIntBE(ts & 0xffffff, 4, 3);
  b.copy(out, 11);
  out.writeUInt32BE(11 + b.length, 11 + b.length);
  return out;
}

function setup() {
  const pubs: FakePublisher[] = [];
  const statuses: LiveDestinationStatus[] = [];
  const relay = new FlvRelay();
  let now = 1000;
  const d = new Destination({
    server: 'rtmps://a.rtmps.youtube.com:443/live2', key: 'SECRET-KEY', relay,
    onStatus: (s) => statuses.push({ ...s }), now: () => now, rateIntervalMs: 1000,
    createPublisher: (server, key) => { const p = new FakePublisher(server, key); pubs.push(p); return p as never; },
  });
  return { d, pubs, relay, statuses, last: () => statuses.at(-1)!, advance: (ms: number) => { now += ms; } };
}

test('connecting, then live when the server accepts the stream; tags flow from a keyframe on', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { d, pubs, relay, last, advance } = setup();
    d.start();
    assert.equal(last().state, 'connecting');
    assert.equal(pubs[0].started, true);
    assert.deepEqual([pubs[0].server, pubs[0].key], ['rtmps://a.rtmps.youtube.com:443/live2', 'SECRET-KEY']);
    relay.push(Buffer.concat([header, tag(FLV_SCRIPT, 0, [2, 0, 1, 0x41]), tag(FLV_VIDEO, 0, [0x17, 0, 0, 0, 0, 1]), tag(FLV_AUDIO, 0, [0xaf, 0, 0x11, 0x90])]));
    relay.push(tag(FLV_VIDEO, 40, [0x17, 1, 0, 0, 0, 9]));
    assert.deepEqual(pubs[0].tags, [], 'nothing is sent before the server accepted the stream');
    advance(500);
    pubs[0].emit('publishing');
    assert.equal(last().state, 'live');
    assert.equal(last().liveSince, 1500);
    relay.push(Buffer.concat([tag(FLV_AUDIO, 60, [0xaf, 1, 7]), tag(FLV_VIDEO, 80, [0x17, 1, 0, 0, 0, 9]), tag(FLV_VIDEO, 113, [0x27, 1, 0, 0, 0, 8])]));
    assert.deepEqual(pubs[0].tags, ['18@0:4', '9@0:6', '8@0:4', '9@0:6', '9@33:6']);
    pubs[0].bytesWritten = 750_000;
    advance(1000);
    mock.timers.tick(1000);
    assert.equal(last().kbps, 6000);
    d.stop();
    assert.equal(last().state, 'idle');
    assert.ok(pubs[0].closed);
    assert.equal(relay.subscriberCount, 0);
  } finally { mock.timers.reset(); }
});

test('a dropped connection retries with growing delays and hides the key', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { d, pubs, last } = setup();
    d.start();
    pubs[0].emit('error', new RtmpError('network', 'Connection refused for rtmps://a.rtmps.youtube.com:443/live2/SECRET-KEY'));
    assert.equal(last().state, 'reconnecting');
    assert.equal(last().error, 'network');
    assert.equal(last().attempts, 1);
    assert.doesNotMatch(last().detail ?? '', /SECRET-KEY/);
    mock.timers.tick(1999);
    assert.equal(pubs.length, 1);
    mock.timers.tick(1);
    assert.equal(pubs.length, 2);
    pubs[1].emit('error', new RtmpError('network', 'reset'));
    assert.equal(last().attempts, 2);
    mock.timers.tick(4000);
    assert.equal(pubs.length, 3);
    pubs[2].emit('publishing');
    assert.equal(last().attempts, 0);
    assert.equal(last().error, undefined);
    d.stop();
  } finally { mock.timers.reset(); }
});

test('a refused key stops retrying', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { d, pubs, last } = setup();
    d.start();
    pubs[0].emit('error', new RtmpError('auth', 'NetStream.Publish.BadName: SECRET-KEY is not valid'));
    assert.equal(last().state, 'error');
    assert.equal(last().error, 'auth');
    assert.equal(last().detail, 'NetStream.Publish.BadName: •••• is not valid');
    mock.timers.tick(60_000);
    assert.equal(pubs.length, 1);
  } finally { mock.timers.reset(); }
});

test('a connection that never goes live times out and retries', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { d, pubs, last } = setup();
    d.start();
    mock.timers.tick(30_000);
    assert.ok(pubs[0].closed);
    assert.equal(last().state, 'reconnecting');
    assert.equal(last().detail, 'Connection timed out');
    d.stop();
  } finally { mock.timers.reset(); }
});

test('a hang-up on publish stops retrying before the first success, but is retried once the stream was live', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const first = setup();
    first.d.start();
    first.pubs[0].emit('error', new RtmpError('auth', 'key is wrong or has expired', true));
    assert.equal(first.last().state, 'error');

    const { d, pubs, last } = setup();
    d.start();
    pubs[0].emit('publishing');
    pubs[0].emit('error', new RtmpError('network', 'Connection closed by the server'));
    mock.timers.tick(2000);
    pubs[1].emit('error', new RtmpError('auth', 'key is wrong or has expired', true));
    assert.equal(last().state, 'reconnecting');
    assert.equal(last().error, 'network');
    d.stop();
  } finally { mock.timers.reset(); }
});
