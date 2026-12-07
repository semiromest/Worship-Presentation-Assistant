import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyGain, downscaleRgba, packRgba, toPlanarStereo } from './frameScale';

test('packRgba drops row padding', () => {
  // 2x2 frame with an 12-byte stride (4 bytes of padding per row).
  const src = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0, 9, 10, 11, 12, 13, 14, 15, 16, 0, 0, 0, 0]);
  const out = packRgba(src, 2, 2, 12);
  assert.deepEqual([...out.data], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
});

test('downscaleRgba keeps the aspect ratio and averages the source area', () => {
  const w = 8, h = 4;
  const src = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { src[i * 4] = 200; src[i * 4 + 3] = (i % w) < w / 2 ? 255 : 0; }
  const out = downscaleRgba(src, w, h, w * 4, 4, 4);
  assert.equal(out.width, 4);
  assert.equal(out.height, 2);
  assert.equal(out.data[0], 200);
  assert.equal(out.data[3], 255, 'left half stays opaque');
  assert.equal(out.data[(3) * 4 + 3], 0, 'right half stays transparent');
  const same = downscaleRgba(src, w, h, w * 4, 100, 100);
  assert.equal(same.width, w, 'never upscales');
});

test('toPlanarStereo copies mono to both sides and keeps two of many channels', () => {
  const samples = 3;
  const mono = new Float32Array([0.1, 0.2, 0.3]);
  const out = toPlanarStereo(new Uint8Array(mono.buffer), 1, samples, samples * 4);
  assert.deepEqual([...out].map((v) => +v.toFixed(2)), [0.1, 0.2, 0.3, 0.1, 0.2, 0.3]);
  const surround = new Float32Array([1, 1, 1, 2, 2, 2, 3, 3, 3]);
  const stereo = toPlanarStereo(new Uint8Array(surround.buffer), 3, samples, samples * 4);
  assert.deepEqual([...stereo], [1, 1, 1, 2, 2, 2]);
});

test('toPlanarStereo reads unaligned native buffers', () => {
  const backing = new Uint8Array(4 * 4 + 1);
  const values = new Float32Array([0.5, -0.5, 0.25, -0.25]);
  backing.set(new Uint8Array(values.buffer), 1);
  const out = toPlanarStereo(backing.subarray(1), 2, 2, 8);
  assert.deepEqual([...out], [0.5, -0.5, 0.25, -0.25]);
});

test('applyGain scales and clips', () => {
  assert.deepEqual([...applyGain(new Float32Array([0.25, -0.75, 0.5]), 2)], [0.5, -1, 1]);
});
