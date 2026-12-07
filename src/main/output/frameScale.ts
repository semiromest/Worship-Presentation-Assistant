/**
 * Pixel and audio helpers for received NDI frames. Pure functions so they can be
 * tested without the native library.
 */

import { downscale4, packRows, type PixelFrame } from '../../shared/pixelFormats';

export type RgbaFrame = PixelFrame;

/** Copies a frame into a new tightly packed buffer (stride = width * 4), dropping row padding. */
export function packRgba(data: Uint8Array, width: number, height: number, stride: number): RgbaFrame {
  return { data: packRows(data, width * 4, height, stride), width, height };
}

/** Downscales RGBA to fit inside maxWidth x maxHeight keeping the aspect ratio (2x2 sample average). */
export function downscaleRgba(data: Uint8Array, width: number, height: number, stride: number, maxWidth: number, maxHeight: number): RgbaFrame {
  if (Math.min(1, maxWidth / width, maxHeight / height) >= 1) return packRgba(data, width, height, stride);
  return downscale4(data, width, height, stride, maxWidth, maxHeight);
}

/**
 * Converts a frame-sync audio capture (32-bit float, one plane per channel, `channelStride` bytes
 * apart) to the planar stereo block the program mixer takes: [left × n, right × n]. Mono is copied
 * to both sides; channels beyond the first two are dropped.
 */
export function toPlanarStereo(data: Uint8Array, channels: number, samples: number, channelStride: number): Float32Array {
  const out = new Float32Array(samples * 2);
  if (channels <= 0 || samples <= 0) return out;
  const floats = (offset: number) => {
    const start = data.byteOffset + offset;
    // Float32Array needs 4-byte alignment; copy when the native buffer is not aligned.
    if (start % 4 === 0 && offset + samples * 4 <= data.byteLength) return new Float32Array(data.buffer, start, samples);
    const copy = new Float32Array(samples);
    new Uint8Array(copy.buffer).set(data.subarray(offset, offset + samples * 4));
    return copy;
  };
  const left = floats(0);
  const right = channels > 1 ? floats(channelStride) : left;
  out.set(left, 0);
  out.set(right, samples);
  return out;
}

/** Multiplies a block by `gain` in place (clamped to ±1). */
export function applyGain(block: Float32Array, gain: number): Float32Array {
  if (gain === 1) return block;
  for (let i = 0; i < block.length; i++) {
    const v = block[i] * gain;
    block[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  return block;
}
