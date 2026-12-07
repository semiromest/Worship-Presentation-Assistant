/**
 * Pixel conversions shared by the NDI receiver, the NDI sender and the studio window's 2D fallback.
 * Pure functions on 8-bit buffers, so they can be tested without the native library.
 */

export interface PixelFrame { data: Uint8Array; width: number; height: number }

/**
 * How received video is laid out: 4 bytes per pixel in RGBA or BGRA order ('x' variants carry no
 * alpha: treat as opaque), or packed 4:2:2 UYVY at 2 bytes per pixel.
 */
export type NdiPixelFormat = 'rgba' | 'rgbx' | 'bgra' | 'bgrx' | 'uyvy';

export const isBgrFormat = (format: NdiPixelFormat): boolean => format === 'bgra' || format === 'bgrx';
export const isOpaqueFormat = (format: NdiPixelFormat): boolean => format === 'uyvy' || format === 'rgbx' || format === 'bgrx';

/** Bytes per row of a tightly packed frame. */
export function packedRowBytes(format: NdiPixelFormat, width: number): number {
  return format === 'uyvy' ? width * 2 : width * 4;
}

/** Copies rows into a new tightly packed buffer, dropping any row padding. */
export function packRows(data: Uint8Array, rowBytes: number, height: number, stride: number): Uint8Array {
  const out = new Uint8Array(rowBytes * height);
  if (stride === rowBytes) out.set(data.subarray(0, rowBytes * height));
  else for (let y = 0; y < height; y++) out.set(data.subarray(y * stride, y * stride + rowBytes), y * rowBytes);
  return out;
}

/** Output size that fits inside maxWidth x maxHeight, keeping the aspect ratio and never enlarging. */
export function fitSize(width: number, height: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Downscales 4-byte pixels to fit maxWidth x maxHeight. Each output pixel averages a 2x2 sample of
 * its source area, enough to keep thumbnails from shimmering at a few ms for 1080p. `swapRedBlue`
 * turns BGRA (offscreen paints) into RGBA (ImageData) in the same pass.
 */
export function downscale4(data: Uint8Array, width: number, height: number, stride: number, maxWidth: number, maxHeight: number, swapRedBlue = false): PixelFrame {
  const { width: outW, height: outH } = fitSize(width, height, maxWidth, maxHeight);
  const out = new Uint8Array(outW * outH * 4);
  const sx = width / outW, sy = height / outH;
  const r = swapRedBlue ? 2 : 0, b = swapRedBlue ? 0 : 2;
  for (let y = 0; y < outH; y++) {
    const rowA = Math.min(height - 1, Math.floor((y + 0.25) * sy)) * stride;
    const rowB = Math.min(height - 1, Math.floor((y + 0.75) * sy)) * stride;
    for (let x = 0; x < outW; x++) {
      const x0 = Math.min(width - 1, Math.floor((x + 0.25) * sx)) * 4;
      const x1 = Math.min(width - 1, Math.floor((x + 0.75) * sx)) * 4;
      const p = rowA + x0, q = rowA + x1, s = rowB + x0, t = rowB + x1;
      const o = (y * outW + x) * 4;
      out[o] = (data[p + r] + data[q + r] + data[s + r] + data[t + r] + 2) >> 2;
      out[o + 1] = (data[p + 1] + data[q + 1] + data[s + 1] + data[t + 1] + 2) >> 2;
      out[o + 2] = (data[p + b] + data[q + b] + data[s + b] + data[t + b] + 2) >> 2;
      out[o + 3] = (data[p + 3] + data[q + 3] + data[s + 3] + data[t + 3] + 2) >> 2;
    }
  }
  return { data: out, width: outW, height: outH };
}

/**
 * Converts limited-range UYVY 4:2:2 to opaque RGBA, scaled to fit maxWidth x maxHeight. NDI uses
 * BT.709 for HD and BT.601 for SD sources. Luma averages two samples per output pixel; chroma comes
 * from the pixel pair, which is all a thumbnail can show anyway.
 */
export function uyvyToRgba(data: Uint8Array, width: number, height: number, stride: number, maxWidth = width, maxHeight = height): PixelFrame {
  const { width: outW, height: outH } = fitSize(width, height, maxWidth, maxHeight);
  const out = new Uint8Array(outW * outH * 4);
  // Fixed point (x256): R = 1.164 Y' + rv V', G = 1.164 Y' - gu U' - gv V', B = 1.164 Y' + bu U'.
  const hd = height >= 720;
  const rv = hd ? 459 : 409, gu = hd ? 55 : 100, gv = hd ? 136 : 208, bu = hd ? 541 : 516;
  const sx = width / outW, sy = height / outH;
  const half = outW === width ? 0 : 0.25;
  for (let y = 0; y < outH; y++) {
    const row = Math.min(height - 1, Math.floor((y + 0.5) * sy)) * stride;
    for (let x = 0; x < outW; x++) {
      const px0 = Math.min(width - 1, Math.floor((x + 0.5 - half) * sx));
      const px1 = Math.min(width - 1, Math.floor((x + 0.5 + half) * sx));
      const pair = row + (px0 >> 1) * 4;
      const u = data[pair] - 128, v = data[pair + 2] - 128;
      const y0 = data[row + (px0 >> 1) * 4 + ((px0 & 1) ? 3 : 1)];
      const y1 = data[row + (px1 >> 1) * 4 + ((px1 & 1) ? 3 : 1)];
      const luma = 298 * (((y0 + y1) >> 1) - 16);
      const o = (y * outW + x) * 4;
      const R = (luma + rv * v + 128) >> 8, G = (luma - gu * u - gv * v + 128) >> 8, B = (luma + bu * u + 128) >> 8;
      out[o] = R < 0 ? 0 : R > 255 ? 255 : R;
      out[o + 1] = G < 0 ? 0 : G > 255 ? 255 : G;
      out[o + 2] = B < 0 ? 0 : B > 255 ? 255 : B;
      out[o + 3] = 255;
    }
  }
  return { data: out, width: outW, height: outH };
}

/** Any received format to a scaled RGBA picture (straight alpha) for an ImageData canvas. */
export function toPreviewRgba(format: NdiPixelFormat, data: Uint8Array, width: number, height: number, stride: number, maxWidth: number, maxHeight: number): PixelFrame {
  if (format === 'uyvy') return uyvyToRgba(data, width, height, stride, maxWidth, maxHeight);
  const out = downscale4(data, width, height, stride, maxWidth, maxHeight, isBgrFormat(format));
  if (isOpaqueFormat(format)) for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  return out;
}
