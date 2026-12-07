import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAtemLibrary, runCameraCommand } from './atemService';
import { loadPanelLibrary } from './panelService';

// The real libraries, without hardware: they load (ESM camera control from this CommonJS main
// process, node-hid's binding) and build the commands this app sends.

test('atem-connection and camera control load and encode camera commands', async () => {
  const lib = await loadAtemLibrary();
  const atem = lib.createAtem();
  try {
    const sent: Array<{ constructor: { name: string }; serialize?: (v: number) => Uint8Array }> = [];
    const fakeAtem = { sendCommand: async (c: never) => { sent.push(c); } };
    const sender = lib.createCameraSender(fakeAtem as never);
    await runCameraCommand(sender, { type: 'iris', camera: 1, value: 0.5 });
    await runCameraCommand(sender, { type: 'whiteBalance', camera: 2, kelvin: 5600, tint: 0 });
    await runCameraCommand(sender, { type: 'gain', camera: 3, db: 12 });
    assert.equal(sent.length, 3);
    assert.ok(sent.every((c) => c.constructor.name === 'CameraControlCommand'));
    assert.equal(lib.isCameraUpdate(sent[0]), false, 'outgoing commands are not updates');
    assert.deepEqual(lib.createCameraState().getAll(), []);
  } finally {
    await atem.destroy();
  }
});

test('the Blackmagic panel library loads its HID binding and lists panels', async () => {
  const lib = await loadPanelLibrary();
  const panels = await lib.list();
  assert.ok(Array.isArray(panels));
});
