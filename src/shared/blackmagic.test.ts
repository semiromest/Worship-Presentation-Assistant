import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apertureToFNumber,
  cameraInputs,
  jogSteps,
  JOG_STEP,
  mapAtemInputs,
  mapAtemMixEffects,
  mapAtemSnapshot,
  mapCameras,
  microPanelLeds,
  normalizeAtemAddress,
  panelActionFor,
  panelModelOf,
  validateAtemCommand,
  validateCameraCommand,
  type AtemStateLike,
} from './blackmagic';

const input = (inputId: number, shortName: string, internalPortType: number, meAvailability = 1) =>
  ({ inputId, shortName, longName: `${shortName} long`, internalPortType, meAvailability });

const STATE: AtemStateLike = {
  info: { productIdentifier: 'ATEM Mini Pro', capabilities: { mixEffects: 1, cameraControl: true } },
  inputs: {
    0: input(0, 'BLK', 1),
    1: input(1, 'CAM1', 0),
    2: input(2, 'CAM2', 0),
    3: input(3, 'CAM3', 0),
    1000: input(1000, 'BARS', 2),
    2001: input(2001, 'COL1', 3),
    3010: input(3010, 'MP1', 4),
    3011: input(3011, 'MP1K', 5),
    10010: input(10010, 'PGM', 128, 0),
    9001: input(9001, 'ME2', 0, 2), // an external input only routable to M/E 2
  },
  video: { mixEffects: [{ index: 0, programInput: 2, previewInput: 1, transitionPosition: { inTransition: true }, fadeToBlack: { isFullyBlack: false, inTransition: false } }] },
};

test('switcher addresses: IPv4 and host names only', () => {
  assert.equal(normalizeAtemAddress(' 192.168.10.240 '), '192.168.10.240');
  assert.equal(normalizeAtemAddress('192.168.10.240:9910'), '192.168.10.240');
  assert.equal(normalizeAtemAddress('atem-mini.local'), 'atem-mini.local');
  for (const bad of ['', '256.1.1.1', '01.2.3.4', '1.2.3', 'http://10.0.0.1', '10.0.0.1/x', 'a b', '10.0.0.1:80', 'a'.repeat(254), 42, null]) {
    assert.equal(normalizeAtemAddress(bad), null, String(bad));
  }
});

test('switcher commands are checked against the connected switcher', () => {
  const snap = mapAtemSnapshot(STATE, [], { status: 'connected', address: '1.2.3.4', error: null });
  assert.deepEqual(validateAtemCommand({ type: 'cut' }), { type: 'cut', me: 0 });
  assert.deepEqual(validateAtemCommand({ type: 'auto', me: 0 }, snap), { type: 'auto', me: 0 });
  assert.deepEqual(validateAtemCommand({ type: 'program', me: 0, input: 3 }, snap), { type: 'program', me: 0, input: 3 });
  assert.equal(validateAtemCommand({ type: 'program', me: 0, input: 99 }, snap), null, 'input the switcher lacks');
  assert.equal(validateAtemCommand({ type: 'cut', me: 1 }, snap), null, 'M/E the switcher lacks');
  assert.equal(validateAtemCommand({ type: 'preview', input: 1.5 }), null);
  assert.equal(validateAtemCommand({ type: 'preview', input: -1 }), null);
  assert.equal(validateAtemCommand({ type: 'macroRun' }), null);
  assert.equal(validateAtemCommand('cut'), null);
});

test('camera commands are clamped to the camera range', () => {
  assert.deepEqual(validateCameraCommand({ type: 'iris', camera: 1, value: 1.4 }), { type: 'iris', camera: 1, value: 1 });
  assert.deepEqual(validateCameraCommand({ type: 'focus', camera: 2, value: -3 }), { type: 'focus', camera: 2, value: 0 });
  assert.deepEqual(validateCameraCommand({ type: 'whiteBalance', camera: 1, kelvin: 20000, tint: -80.4 }), { type: 'whiteBalance', camera: 1, kelvin: 10000, tint: -50 });
  assert.deepEqual(validateCameraCommand({ type: 'gain', camera: 1, db: 7.6 }), { type: 'gain', camera: 1, db: 8 });
  assert.deepEqual(validateCameraCommand({ type: 'autoFocus', camera: 4 }), { type: 'autoFocus', camera: 4 });
  assert.equal(validateCameraCommand({ type: 'iris', camera: 0, value: 0.5 }), null);
  assert.equal(validateCameraCommand({ type: 'iris', camera: 256, value: 0.5 }), null);
  assert.equal(validateCameraCommand({ type: 'iris', camera: 1, value: Number.NaN }), null);
  assert.equal(validateCameraCommand({ type: 'colorBars', camera: 1 }), null);
});

test('state mapping keeps switchable sources in operator order', () => {
  const inputs = mapAtemInputs(STATE);
  assert.deepEqual(inputs.map((i) => i.shortName), ['CAM1', 'CAM2', 'CAM3', 'MP1', 'COL1', 'BARS', 'BLK']);
  assert.deepEqual(cameraInputs({ inputs }).map((i) => i.id), [1, 2, 3]);
  // Inputs without M/E availability (old protocol) stay.
  assert.equal(mapAtemInputs({ inputs: [input(5, 'X', 0, undefined as unknown as number)] }).length, 1);
  assert.deepEqual(mapAtemMixEffects(STATE), [{ index: 0, program: 2, preview: 1, inTransition: true, fadeToBlack: false }]);
});

test('snapshot without state is idle but keeps connection fields', () => {
  const snap = mapAtemSnapshot(undefined, [], { status: 'connecting', address: '10.0.0.5', error: null });
  assert.equal(snap.status, 'connecting');
  assert.equal(snap.address, '10.0.0.5');
  assert.deepEqual(snap.inputs, []);
});

test('camera state maps to what the sliders show', () => {
  const cams = mapCameras([
    { cameraId: 1, lens: { focus: 0.25, iris: 4 }, video: { whiteBalance: [3200, 5], gain: 6 } },
    { cameraId: 2, lens: { focus: 2, iris: 0 }, video: { whiteBalance: [0, 0], gain: 0 } },
    { cameraId: 40, lens: { focus: 0, iris: 0 }, video: { whiteBalance: [0, 0], gain: 0 } },
  ], mapAtemInputs(STATE));
  assert.deepEqual(cams.map((c) => c.id), [1, 2], 'only cameras on external inputs');
  assert.deepEqual(cams[0], { id: 1, focus: 0.25, fNumber: 4, kelvin: 3200, tint: 5, gainDb: 6 });
  assert.equal(cams[1].focus, 1);
  assert.equal(cams[1].kelvin, 5600, 'unreported white balance shows the default');
  assert.equal(apertureToFNumber(0), 0);
  assert.equal(apertureToFNumber(5), 5.7);
  const noCcu = mapAtemSnapshot({ ...STATE, info: { capabilities: { cameraControl: false } } }, [{ cameraId: 1, lens: { focus: 0, iris: 0 }, video: { whiteBalance: [0, 0], gain: 0 } }], { status: 'connected', address: 'a', error: null });
  assert.equal(noCcu.cameraControl, false);
  assert.deepEqual(noCcu.cameras, []);
});

test('Speed Editor buttons map to slides, scenes and the switcher', () => {
  const se = panelModelOf('davinci-resolve-speed-editor');
  assert.equal(se, 'speed-editor');
  assert.deepEqual(panelActionFor(se, 'cam1'), { type: 'scene', index: 0 });
  assert.deepEqual(panelActionFor(se, 'cam9'), { type: 'scene', index: 8 });
  assert.equal(panelActionFor(se, 'cam10'), null);
  assert.deepEqual(panelActionFor(se, 'in'), { type: 'slide', direction: 'prev' });
  assert.deepEqual(panelActionFor(se, 'out'), { type: 'slide', direction: 'next' });
  assert.deepEqual(panelActionFor(se, 'esc'), { type: 'blackout' });
  assert.deepEqual(panelActionFor(se, 'cut'), { type: 'atem', command: 'cut' });
  assert.deepEqual(panelActionFor(se, 'dis'), { type: 'atem', command: 'auto' });
  assert.equal(panelActionFor(se, 'snap'), null);
  assert.equal(panelActionFor('other', 'cut'), null);
});

test('ATEM Micro Panel buttons map to buses, scenes and slides', () => {
  const mp = panelModelOf('atem-micro-panel');
  assert.deepEqual(panelActionFor(mp, 'program3'), { type: 'atem-input', bus: 'program', index: 2 });
  assert.deepEqual(panelActionFor(mp, 'preview10'), { type: 'atem-input', bus: 'preview', index: 9 });
  assert.equal(panelActionFor(mp, 'preview11'), null);
  assert.deepEqual(panelActionFor(mp, 'key4-on'), { type: 'scene', index: 3 });
  assert.deepEqual(panelActionFor(mp, 'auto'), { type: 'atem', command: 'auto' });
  assert.deepEqual(panelActionFor(mp, 'dsk2-cut'), { type: 'slide', direction: 'next' });
});

test('jog travel becomes whole slide steps and keeps the remainder', () => {
  assert.deepEqual(jogSteps(0, JOG_STEP / 2), { steps: 0, rest: JOG_STEP / 2 });
  assert.deepEqual(jogSteps(JOG_STEP / 2, JOG_STEP), { steps: 1, rest: JOG_STEP / 2 });
  assert.deepEqual(jogSteps(0, -JOG_STEP * 2.5), { steps: -2, rest: -JOG_STEP / 2 });
  assert.deepEqual(jogSteps(10, Number.NaN), { steps: 0, rest: 10 });
});

test('Micro Panel tally lights program red and preview green', () => {
  const snap = mapAtemSnapshot(STATE, [], { status: 'connected', address: 'a', error: null });
  const leds = Object.fromEntries(microPanelLeds(snap).map((l) => [l.key, l.led]));
  assert.equal(leds.program2, 'red');
  assert.equal(leds.preview1, 'green');
  assert.equal(leds.program1, 'off');
  assert.equal(leds.program10, 'off');
  assert.equal(Object.keys(leds).length, 20);
  assert.ok(microPanelLeds({ ...snap, status: 'connecting' }).every((l) => l.led === 'off'), 'dark while not connected');
});
