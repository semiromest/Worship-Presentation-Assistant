import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { AtemService, type AtemLibrary, type AtemLike, type CameraSenderLike } from './atemService';
import type { AtemSnapshot, AtemStateLike, CameraStateLike } from '../../shared/blackmagic';

const STATE: AtemStateLike = {
  info: { productIdentifier: 'ATEM Mini', capabilities: { mixEffects: 1, cameraControl: true } },
  inputs: {
    1: { inputId: 1, shortName: 'CAM1', longName: 'Camera 1', internalPortType: 0, meAvailability: 1 },
    2: { inputId: 2, shortName: 'CAM2', longName: 'Camera 2', internalPortType: 0, meAvailability: 1 },
  },
  video: { mixEffects: [{ index: 0, programInput: 1, previewInput: 2 }] },
};

class FakeAtem extends EventEmitter implements AtemLike {
  state: unknown = undefined;
  calls: unknown[][] = [];
  async connect(address: string) { this.calls.push(['connect', address]); }
  async disconnect() { this.calls.push(['disconnect']); }
  async destroy() { this.calls.push(['destroy']); }
  async cut(me?: number) { this.calls.push(['cut', me]); }
  async autoTransition(me?: number) { this.calls.push(['auto', me]); }
  async fadeToBlack(me?: number) { this.calls.push(['ftb', me]); }
  async changeProgramInput(input: number, me?: number) { this.calls.push(['program', input, me]); }
  async changePreviewInput(input: number, me?: number) { this.calls.push(['preview', input, me]); }
  /** Simulates the switcher's handshake and state dump. */
  online() { this.state = STATE; this.emit('connected'); }
}

function fixture() {
  const atems: FakeAtem[] = [];
  const cameraCalls: unknown[][] = [];
  let cameras: CameraStateLike[] = [];
  const sender = new Proxy({}, { get: (_t, name) => async (...args: unknown[]) => { cameraCalls.push([name, ...args]); } }) as CameraSenderLike;
  const lib: AtemLibrary = {
    createAtem: () => { const a = new FakeAtem(); atems.push(a); return a; },
    createCameraSender: () => sender,
    createCameraState: () => ({
      reset: () => { cameras = []; },
      getAll: () => cameras,
      applyCommands: (commands) => {
        cameras = (commands as unknown as Array<{ camera: CameraStateLike }>).map((c) => c.camera);
        return cameras;
      },
    }),
    isCameraUpdate: (c) => !!(c as { camera?: unknown }).camera,
  };
  const pushes: AtemSnapshot[] = [];
  const service = new AtemService({ onState: (s) => pushes.push(s), load: async () => lib, throttleMs: 0 });
  return { service, atems, cameraCalls, pushes, setCameras: (c: CameraStateLike[]) => { cameras = c; } };
}

test('connects, reports the switcher and runs commands', async () => {
  const { service, atems, pushes } = fixture();
  await assert.rejects(service.connect('not an address!'), /Invalid/);
  const first = await service.connect('192.168.10.240');
  assert.equal(first.status, 'connecting');
  const atem = atems[0];
  assert.deepEqual(atem.calls[0], ['connect', '192.168.10.240']);
  assert.equal(await service.command({ type: 'cut' }), false, 'nothing runs before the handshake');
  atem.online();
  const snap = service.getState();
  assert.equal(snap.status, 'connected');
  assert.equal(snap.model, 'ATEM Mini');
  assert.deepEqual(snap.mixEffects[0], { index: 0, program: 1, preview: 2, inTransition: false, fadeToBlack: false });
  assert.equal(pushes.at(-1)?.status, 'connected');

  assert.equal(await service.command({ type: 'preview', me: 0, input: 1 }), true);
  assert.equal(await service.command({ type: 'auto', me: 0 }), true);
  assert.equal(await service.command({ type: 'program', me: 0, input: 77 }), false, 'unknown input');
  assert.equal(await service.command({ type: 'cut', me: 3 }), false, 'unknown M/E');
  assert.deepEqual(atem.calls.slice(1), [['preview', 1, 0], ['auto', 0]]);
});

test('camera control goes through the switcher and its reports reach the snapshot', async () => {
  const { service, atems, cameraCalls } = fixture();
  await service.connect('10.0.0.2');
  atems[0].online();
  assert.equal(await service.camera({ type: 'iris', camera: 1, value: 0.3 }), true);
  assert.equal(await service.camera({ type: 'gain', camera: 2, db: 99 }), true);
  assert.equal(await service.camera({ type: 'iris', camera: 0, value: 0.3 }), false);
  assert.deepEqual(cameraCalls, [['lensIrisNormalised', 1, 0.3], ['videoGain', 2, 36]]);

  atems[0].emit('receivedCommands', [{ camera: { cameraId: 2, lens: { focus: 0.5, iris: 4 }, video: { whiteBalance: [3200, 0], gain: 12 } } }, { other: true }]);
  assert.deepEqual(service.getState().cameras, [{ id: 2, focus: 0.5, fNumber: 4, kelvin: 3200, tint: 0, gainDb: 12 }]);
});

test('reconnecting replaces the old switcher and ignores its late events', async () => {
  const { service, atems } = fixture();
  await service.connect('10.0.0.2');
  await service.connect('10.0.0.3');
  assert.deepEqual(atems[0].calls.at(-1), ['destroy']);
  atems[0].online();
  assert.equal(service.getState().status, 'connecting', 'old switcher ignored');
  assert.equal(service.getState().address, '10.0.0.3');
  atems[1].online();
  assert.equal(service.getState().status, 'connected');
  atems[1].emit('disconnected');
  assert.equal(service.getState().status, 'connecting', 'atem-connection retries on its own');
  const off = await service.disconnect();
  assert.equal(off.status, 'disconnected');
  assert.equal(off.address, '');
  assert.equal(await service.command({ type: 'cut' }), false);
});

test('a library that cannot load leaves an error, not a crash', async () => {
  const pushes: AtemSnapshot[] = [];
  const service = new AtemService({ onState: (s) => pushes.push(s), load: async () => { throw new Error('no freetype'); } });
  const snap = await service.connect('10.0.0.9');
  assert.equal(snap.status, 'disconnected');
  assert.equal(snap.error, 'no freetype');
});

test('state pushes are coalesced while a transition runs', async () => {
  const pushes: AtemSnapshot[] = [];
  let atem: FakeAtem | null = null;
  const lib: AtemLibrary = {
    createAtem: () => (atem = new FakeAtem()),
    createCameraSender: () => ({}) as CameraSenderLike,
    createCameraState: () => ({ reset() {}, getAll: () => [], applyCommands: () => [] }),
    isCameraUpdate: () => false,
  };
  const service = new AtemService({ onState: (s) => pushes.push(s), load: async () => lib, throttleMs: 30 });
  await service.connect('10.0.0.2');
  atem!.online();
  const before = pushes.length;
  for (let i = 0; i < 20; i++) atem!.emit('stateChanged', STATE, ['video.mixEffects.0.transitionPosition']);
  assert.ok(pushes.length - before <= 1, 'at most one push right away');
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(pushes.length - before <= 2, 'one trailing push');
  await service.dispose();
});
