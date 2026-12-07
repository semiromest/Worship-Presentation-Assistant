import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AccessUnitSplitter, dshowCaptureArgs, hasIdr, isFormatRejected, parseDshowDevices } from './dshowCapture';

test('parses DirectShow device lists of old and new ffmpeg', () => {
  const modern = [
    '[dshow @ 0000] "Integrated Camera" (video)',
    '[dshow @ 0000]   Alternative name "@device_pnp_\\\\?\\usb#vid_04f2"',
    '[dshow @ 0000] "Blackmagic WDM Capture" (video)',
    '[dshow @ 0000] "Microphone (Realtek)" (audio)',
    'dummy: Immediate exit requested',
  ].join('\r\n');
  assert.deepEqual(parseDshowDevices(modern), ['Integrated Camera', 'Blackmagic WDM Capture']);
  const legacy = [
    '[dshow @ 0000] DirectShow video devices (some may be both video and audio devices)',
    '[dshow @ 0000]  "Decklink Video Capture"',
    '[dshow @ 0000] DirectShow audio devices',
    '[dshow @ 0000]  "Decklink Audio Capture"',
  ].join('\n');
  assert.deepEqual(parseDshowDevices(legacy), ['Decklink Video Capture']);
});

test('builds a low-latency capture command', () => {
  const args = dshowCaptureArgs('Blackmagic WDM Capture', 'h264_nvenc', { width: 1920, height: 1080, fps: 50 });
  assert.ok(args.includes('video=Blackmagic WDM Capture'));
  assert.deepEqual(args.slice(args.indexOf('-video_size'), args.indexOf('-video_size') + 4), ['-video_size', '1920x1080', '-framerate', '50']);
  assert.equal(args[args.indexOf('-g') + 1], '50');
  assert.equal(args[args.indexOf('-bf') + 1], '0');
  assert.equal(args.at(-1), 'pipe:1');
  assert.ok(!dshowCaptureArgs('X', 'h264_mf').includes('-video_size'));
  assert.ok(isFormatRejected('[dshow @ 0] Could not set video options\nvideo=X: I/O error'));
});

const aud = [0, 0, 0, 1, 0x09, 0xf0];
const idr = [0, 0, 1, 0x65, 0x88, 0x84];
const slice = [0, 0, 1, 0x41, 0x9a, 0x02];

test('splits an Annex-B stream at access unit delimiters, across chunk borders', () => {
  const stream = Uint8Array.from([...aud, 0, 0, 0, 1, 0x67, 0x42, ...idr, ...aud, ...slice, ...aud, ...slice]);
  const splitter = new AccessUnitSplitter();
  const units = [];
  for (let i = 0; i < stream.length; i += 5) units.push(...splitter.push(stream.subarray(i, i + 5)));
  assert.equal(units.length, 2);
  assert.equal(units[0].keyframe, true);
  assert.equal(units[1].keyframe, false);
  assert.deepEqual([...units[0].data.subarray(0, 5)], [0, 0, 0, 1, 0x09]);
  assert.deepEqual([...units[1].data], [...aud, ...slice]);
  assert.equal(hasIdr(Uint8Array.from(slice)), false);
});
