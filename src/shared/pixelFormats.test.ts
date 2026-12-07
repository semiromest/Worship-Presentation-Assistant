import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downscale4, fitSize, packRows, uyvyToRgba } from './pixelFormats';

test('packRows drops row padding', () => {
  const src = new Uint8Array([1, 2, 3, 4, 0, 0, 5, 6, 7, 8, 0, 0]);
  assert.deepEqual([...packRows(src, 4, 2, 6)], [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('fitSize keeps the aspect ratio and never enlarges', () => {
  assert.deepEqual(fitSize(1920, 1080, 640, 360), { width: 640, height: 360 });
  assert.deepEqual(fitSize(1080, 1920, 640, 360), { width: 203, height: 360 });
  assert.deepEqual(fitSize(320, 180, 640, 360), { width: 320, height: 180 });
});

test('downscale4 can swap BGRA to RGBA while averaging', () => {
  const w = 4, h = 2;
  const bgra = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) bgra.set([10, 20, 200, 255], i * 4);
  const out = downscale4(bgra, w, h, w * 4, 2, 1, true);
  assert.equal(out.width, 2);
  assert.deepEqual([...out.data.subarray(0, 4)], [200, 20, 10, 255]);
});

test('uyvyToRgba converts limited-range BT.709 colours', () => {
  // One HD-sized row is not needed for the maths; height >= 720 selects BT.709.
  const width = 2, height = 720, stride = width * 2;
  const frame = (u: number, y: number, v: number) => {
    const data = new Uint8Array(stride * height);
    for (let r = 0; r < height; r++) data.set([u, y, v, y], r * stride);
    return uyvyToRgba(data, width, height, stride);
  };
  const near = (actual: Uint8Array, expected: number[]) => expected.forEach((e, i) => assert.ok(Math.abs(actual[i] - e) <= 2, `${[...actual.subarray(0, 4)]} ≈ ${expected}`));
  near(frame(128, 16, 128).data, [0, 0, 0, 255]);
  near(frame(128, 235, 128).data, [255, 255, 255, 255]);
  // BT.709 pure red is Y=63, U=102, V=240.
  near(frame(102, 63, 240).data, [255, 0, 0, 255]);
});

test('uyvyToRgba reads the luma of odd pixels and scales down', () => {
  const width = 4, height = 2, stride = width * 2 + 4;
  const data = new Uint8Array(stride * height);
  for (let r = 0; r < height; r++) data.set([128, 16, 128, 235, 128, 16, 128, 235], r * stride);
  const full = uyvyToRgba(data, width, height, stride);
  assert.deepEqual([full.data[0], full.data[4]], [0, 255], 'even pixel dark, odd pixel bright');
  const small = uyvyToRgba(data, width, height, stride, 2, 1);
  assert.equal(small.width, 2);
  assert.ok(small.data[0] > 100 && small.data[0] < 160, 'a pair averages to mid grey');
});
