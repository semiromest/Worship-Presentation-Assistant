import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LiveStreamService } from './liveStreamService';
import { LiveStreamStore } from './liveStreamStore';
import { publishUrl, type LiveDestinationStatus, type LiveStreamStatus } from '../../shared/liveStream';

class FakeWorker extends EventEmitter {
  messages: any[] = [];
  postMessage(message: any) { this.messages.push(message); }
  async terminate() { return 0; }
  reply(message: unknown) { this.emit('message', message); }
}

const cipher = { available: () => true, encrypt: (t: string) => Buffer.from(t), decrypt: (b: Buffer) => b.toString() };

async function setup(opts: { encoders?: string[]; found?: boolean; open?: boolean } = {}) {
  const store = new LiveStreamStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'live-svc-')), 'live.json'), cipher);
  const workers: FakeWorker[] = [];
  const statuses: LiveStreamStatus[] = [];
  const destinations: { url: string; started: boolean }[] = [];
  const frames: string[] = [];
  const service = new LiveStreamService({
    store,
    ffmpegCandidates: () => ['ffmpeg'],
    onStatus: (s) => statuses.push(s),
    ensureSource: async () => opts.open !== false,
    requestFrame: (s) => frames.push(s),
    inputSize: { width: 1920, height: 1080 },
    createWorker: () => { const w = new FakeWorker(); workers.push(w); return w as never; },
    locate: async () => (opts.found === false ? null : { path: 'ffmpeg', version: '7', license: 'lgpl' as const }),
    probe: async () => ({ encoders: (opts.encoders ?? ['h264_mf']) as never, encoderErrors: { h264_nvenc: 'old driver' } }),
    createDestination: (o) => { const d = { url: publishUrl(o.server, o.key), started: false, start() { d.started = true; }, stop() { d.started = false; } }; destinations.push(d); return d; },
  });
  return { service, store, workers, statuses, destinations, frames, last: () => statuses.at(-1)! };
}

test('start: encodes the program once and sends it to every enabled destination', async () => {
  const { service, store, workers, destinations, frames, last } = await setup();
  await store.saveDestination({ platform: 'youtube', name: 'YT', server: 'rtmps://a.rtmps.youtube.com:443/live2', enabled: true, key: 'YT-KEY-1' });
  await store.saveDestination({ platform: 'facebook', name: 'FB', server: 'rtmps://live-api-s.facebook.com:443/rtmp/', enabled: true, key: 'FB-KEY-1' });
  await store.saveDestination({ platform: 'custom', name: 'off', server: 'rtmp://x/live', enabled: false, key: 'OFF-KEY' });
  await service.start();
  assert.equal(last().starting, true);
  const start = workers[0].messages[0];
  assert.equal(start.type, 'start');
  assert.equal(start.width, 1920);
  assert.ok(start.args.includes('h264_mf'));
  // Facebook is a target: Main profile is not needed for MF (no profile flag) but the args never carry keys.
  assert.ok(!start.args.join(' ').includes('KEY'));
  workers[0].reply({ type: 'started' });
  assert.equal(last().active, true);
  assert.deepEqual(frames, ['virtual:program']);
  assert.deepEqual(destinations.map((d) => [d.url, d.started]), [
    ['rtmps://a.rtmps.youtube.com:443/live2/YT-KEY-1', true],
    ['rtmps://live-api-s.facebook.com:443/rtmp/FB-KEY-1', true],
  ]);
  service.stop();
  assert.equal(last().active, false);
  assert.ok(destinations.every((d) => !d.started));
  assert.equal(workers[0].messages.at(-1).type, 'stop');
});

test('refuses to start without a key, without ffmpeg, without a working encoder', async () => {
  let s = await setup();
  await s.service.start();
  assert.equal(s.last().error, 'no-key');

  s = await setup({ found: false });
  await s.store.saveDestination({ platform: 'custom', name: '', server: 'rtmp://x/live', enabled: true, key: 'K-1234' });
  await s.service.start();
  assert.equal(s.last().error, 'ffmpeg-missing');

  s = await setup({ encoders: [] });
  await s.store.saveDestination({ platform: 'custom', name: '', server: 'rtmp://x/live', enabled: true, key: 'K-1234' });
  await s.service.start();
  assert.equal(s.last().error, 'encoder');
  assert.equal(s.last().detail, 'old driver');
  assert.equal(s.workers.length, 0);
});

test('frames and sound go only from the source output, one frame in flight at a time', async () => {
  const { service, store, workers } = await setup();
  await store.saveDestination({ platform: 'custom', name: '', server: 'rtmp://x/live', enabled: true, key: 'K-1234' });
  await service.start();
  workers[0].reply({ type: 'started' });
  const image = (n: number) => ({ getSize: () => ({ width: 2, height: 1 }), toBitmap: () => Buffer.from([n, 0, 0, 255, n, 0, 0, 255]) }) as never;
  service.pushImage('virtual:studio', image(1));
  service.pushImage('virtual:program', image(2));
  service.pushImage('virtual:program', image(3));
  service.pushImage('virtual:program', image(4));
  let frames = workers[0].messages.filter((m) => m.type === 'frame');
  assert.equal(frames.length, 1);
  assert.equal(new Uint8Array(frames[0].data)[0], 2);
  workers[0].reply({ type: 'frame-accepted' });
  frames = workers[0].messages.filter((m) => m.type === 'frame');
  assert.equal(new Uint8Array(frames[1].data)[0], 4);
  const block = new Float32Array([0.5, 0.5]);
  service.pushAudio('virtual:program', 'music', block);
  service.pushAudio('virtual:studio', 'mic', block);
  assert.equal(block[0], 0.5, 'the caller keeps its block');
  assert.deepEqual(workers[0].messages.filter((m) => m.type === 'audio').map((m) => m.source), ['music']);
  service.stop();
});

test('an encoder that fails at once ends the stream with the reason', async () => {
  const { service, store, workers, destinations, last } = await setup();
  await store.saveDestination({ platform: 'custom', name: '', server: 'rtmp://x/live', enabled: true, key: 'K-1234' });
  await service.start();
  workers[0].reply({ type: 'started' });
  workers[0].reply({ type: 'exit', code: 1, errors: 'Error while opening encoder', stopping: false });
  assert.equal(last().active, false);
  assert.equal(last().error, 'encoder');
  assert.ok(destinations.every((d) => !d.started));
  assert.equal(workers.length, 1);
});

test('Instagram gets the 9:16 picture from the same encode; landscape destinations the 16:9 one', async () => {
  const relays: unknown[] = [];
  const { service, store, workers, last } = await setup();
  const original = (service as any).options.createDestination;
  (service as any).options.createDestination = (o: any) => { relays.push(o.relay); return original(o); };
  await store.saveDestination({ platform: 'youtube', name: 'YT', server: 'rtmps://a.rtmps.youtube.com:443/live2', enabled: true, key: 'YT-KEY-1' });
  const ig = await store.saveDestination({ platform: 'instagram', name: 'IG', server: 'rtmps://live-upload.instagram.com:443/rtmp/', enabled: true, key: 'IG-KEY-1' });
  assert.equal(ig.vertical, true);
  await service.start();
  const start = workers[0].messages[0];
  assert.equal(start.outputs, 2);
  assert.ok(start.args.includes('pipe:4'));
  assert.deepEqual([last().width, last().height, last().verticalWidth, last().verticalHeight], [1920, 1080, 1080, 1920]);
  workers[0].reply({ type: 'started' });
  assert.equal(relays.length, 2);
  assert.notEqual(relays[0], relays[1]);
  service.stop();
});

test('only vertical destinations: a single 9:16 encode on stdout', async () => {
  const { service, store, workers, last } = await setup();
  await store.update({ quality: '720p30', verticalLayout: 'fit' });
  await store.saveDestination({ platform: 'instagram', name: 'IG', server: 'rtmps://live-upload.instagram.com:443/rtmp/', enabled: true, key: 'IG-KEY-1' });
  await service.start();
  const start = workers[0].messages[0];
  assert.equal(start.outputs, 1);
  assert.ok(!start.args.includes('pipe:4'));
  assert.match(start.args[start.args.indexOf('-filter_complex') + 1], /pad=720:1280/);
  assert.equal(last().width, undefined);
  assert.equal(last().verticalWidth, 720);
  service.stop();
});

test('one destination that stopped with an error is tried again with its current key; the others go on', async () => {
  const { service, store, workers, destinations } = await setup();
  const reports = new Map<string, (s: LiveDestinationStatus) => void>();
  const original = (service as any).options.createDestination;
  (service as any).options.createDestination = (o: any) => { reports.set(o.key, o.onStatus); return original(o); };
  await store.saveDestination({ platform: 'youtube', name: 'YT', server: 'rtmps://a.rtmps.youtube.com:443/live2', enabled: true, key: 'YT-KEY-1' });
  const fb = await store.saveDestination({ platform: 'facebook', name: 'FB', server: 'rtmps://live-api-s.facebook.com:443/rtmp/', enabled: true, key: 'FB-BAD' });
  await service.start();
  workers[0].reply({ type: 'started' });

  // A live destination is not restarted.
  assert.equal(service.retryDestination(fb.id), false);
  reports.get('FB-BAD')!({ state: 'error', error: 'auth', attempts: 1, kbps: 0 });
  await store.saveDestination({ id: fb.id, platform: 'facebook', name: 'FB', server: 'rtmps://live-api-s.facebook.com:443/rtmp/', enabled: true, key: 'FB-GOOD' });
  assert.equal(service.retryDestination(fb.id), true);
  assert.deepEqual(destinations.map((d) => [d.url, d.started]), [
    ['rtmps://a.rtmps.youtube.com:443/live2/YT-KEY-1', true],
    ['rtmps://live-api-s.facebook.com:443/rtmp/FB-BAD', false],
    ['rtmps://live-api-s.facebook.com:443/rtmp/FB-GOOD', true],
  ]);
  // The stopped one's last report no longer reaches the status.
  reports.get('FB-BAD')!({ state: 'idle', attempts: 0, kbps: 0 });
  assert.equal(service.current.destinations[fb.id]?.state, 'error');
  service.stop();
});
