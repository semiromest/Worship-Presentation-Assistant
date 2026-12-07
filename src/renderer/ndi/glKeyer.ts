import type { StudioChroma, StudioCrop } from '../../shared/ndiStudio';
import { isBgrFormat, isOpaqueFormat, packedRowBytes, toPreviewRgba, type NdiPixelFormat } from '../../shared/pixelFormats';

/**
 * Draws one studio source (camera video or a received NDI frame) into a canvas with crop, mirror,
 * brightness/contrast/saturation and an optional chroma key, in a single WebGL pass. The key works
 * like the common broadcast keyers: distance from the key colour in the chroma (CbCr) plane, a
 * smooth edge above the threshold and spill reduction (desaturating what is left near the key).
 *
 * Received NDI frames are uploaded as they come: UYVY 4:2:2 (opaque sources) is converted to RGB in
 * the same pass (BT.709 for HD, BT.601 for SD, like NDI), so no CPU conversion happens anywhere.
 * Brightness/contrast/saturation are a few multiply-adds per pixel on the GPU: they cost nothing
 * measurable (GTX 1650, 1080p: the whole pass stays well under a millisecond).
 *
 * Falls back to Canvas 2D (no chroma key) when WebGL is not available on the machine.
 */
export interface DrawParams {
  crop: StudioCrop;
  mirror: boolean;
  brightness: number;
  contrast: number;
  saturation: number;
  chroma: StudioChroma;
}

export type DrawSource =
  /** A playing camera, or a decoded phone frame (WebCodecs VideoFrame): uploaded by the GPU directly. */
  | { kind: 'element'; element: HTMLVideoElement | VideoFrame; width: number; height: number }
  | { kind: 'pixels'; format: NdiPixelFormat; data: Uint8Array; width: number; height: number };

const VERTEX = `
attribute vec2 p;
varying vec2 v;
void main() { v = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v;
uniform sampler2D tex;
uniform vec4 format;    // uyvy, swap red/blue, force opaque, BT.709
uniform float srcWidth; // source width in pixels (UYVY textures hold two pixels per texel)
uniform vec4 crop;      // left, top, right, bottom
uniform float mirror;
uniform vec3 adjust;    // brightness, contrast, saturation
uniform float chroma;
uniform vec3 keyColor;
uniform vec3 keyParams; // similarity, smoothness, spill
vec2 cbcr(vec3 c) {
  return vec2(c.r * -0.1687 + c.g * -0.3313 + c.b * 0.5 + 0.5, c.r * 0.5 + c.g * -0.4187 + c.b * -0.0813 + 0.5);
}
vec4 source(vec2 uv) {
  if (format.x < 0.5) {
    vec4 c = texture2D(tex, uv);
    if (format.y > 0.5) c = c.bgra;
    if (format.z > 0.5) c.a = 1.0;
    return c;
  }
  // Packed U Y0 V Y1: one texel per pixel pair, sampled exactly (NEAREST) at the pair's centre.
  float px = min(floor(uv.x * srcWidth), srcWidth - 1.0);
  vec4 t = texture2D(tex, vec2((floor(px * 0.5) + 0.5) / (srcWidth * 0.5), uv.y));
  float y = (mod(px, 2.0) < 0.5 ? t.g : t.a) - 0.0625;
  float u = t.r - 0.5, cr = t.b - 0.5;
  vec3 rgb = format.w > 0.5
    ? vec3(1.1644 * y + 1.7927 * cr, 1.1644 * y - 0.2132 * u - 0.5329 * cr, 1.1644 * y + 2.1124 * u)
    : vec3(1.1644 * y + 1.5960 * cr, 1.1644 * y - 0.3918 * u - 0.8130 * cr, 1.1644 * y + 2.0172 * u);
  return vec4(clamp(rgb, 0.0, 1.0), 1.0);
}
void main() {
  float x = mirror > 0.5 ? 1.0 - v.x : v.x;
  vec2 uv = vec2(mix(crop.x, 1.0 - crop.z, x), mix(crop.y, 1.0 - crop.w, v.y));
  vec4 color = source(uv);
  if (chroma > 0.5) {
    float d = distance(cbcr(color.rgb), cbcr(keyColor)) - keyParams.x;
    float alpha = pow(clamp(d / max(keyParams.y, 0.0001), 0.0, 1.0), 1.5);
    float spill = pow(clamp(d / max(keyParams.z, 0.0001), 0.0, 1.0), 1.5);
    float luma = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
    color.rgb = mix(vec3(luma), color.rgb, spill);
    color.a *= alpha;
  }
  color.rgb = (color.rgb - 0.5) * adjust.y + 0.5;
  color.rgb *= adjust.x;
  float l = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
  color.rgb = clamp(mix(vec3(l), color.rgb, adjust.z), 0.0, 1.0);
  gl_FragColor = vec4(color.rgb * color.a, color.a);
}`;

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export class SourceRenderer {
  private gl: WebGLRenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private scratch: HTMLCanvasElement | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private texture: WebGLTexture | null = null;
  private program: WebGLProgram | null = null;
  private buffer: WebGLBuffer | null = null;
  private shaders: WebGLShader[] = [];
  private filter = 0;
  private disposed = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    // A canvas keeps its context for life: a renderer made again for the same canvas (a changed source,
    // React's development double mount) gets the same context back and builds its own resources on it.
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: true });
    if (gl && !gl.isContextLost() && this.setup(gl)) this.gl = gl;
    else if (!gl) this.ctx2d = canvas.getContext('2d');
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
  }

  // A GPU reset loses every context; asking for a restore and rebuilding keeps the source on screen.
  private readonly onLost = (event: Event) => { event.preventDefault(); this.gl = null; this.filter = 0; };
  private readonly onRestored = () => {
    if (this.disposed) return;
    const gl = this.canvas.getContext('webgl');
    if (gl && this.setup(gl)) this.gl = gl;
  };

  /** True when the chroma key is available (WebGL). */
  get keying(): boolean { return !!this.gl; }

  private setup(gl: WebGLRenderingContext): boolean {
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    if (!vs || !fs || !program) return false;
    this.shaders = [vs, fs];
    this.program = program;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    this.buffer = buffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    this.uniforms = {};
    for (const name of ['tex', 'crop', 'mirror', 'adjust', 'chroma', 'keyColor', 'keyParams', 'format', 'srcWidth']) this.uniforms[name] = gl.getUniformLocation(program, name);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    this.setFilter(gl, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // NDI frames carry straight alpha; the shader premultiplies on output. Rows are tightly packed.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.uniform1i(this.uniforms.tex, 0);
    return true;
  }

  /** Output size for a source after cropping. */
  static outputSize(width: number, height: number, crop: StudioCrop): { width: number; height: number } {
    return {
      width: Math.max(2, Math.round(width * (1 - crop.left - crop.right))),
      height: Math.max(2, Math.round(height * (1 - crop.top - crop.bottom))),
    };
  }

  draw(source: DrawSource, params: DrawParams): void {
    if (!source.width || !source.height) return;
    const size = SourceRenderer.outputSize(source.width, source.height, params.crop);
    if (this.canvas.width !== size.width) this.canvas.width = size.width;
    if (this.canvas.height !== size.height) this.canvas.height = size.height;
    if (this.gl) this.drawGl(this.gl, source, params);
    else if (this.ctx2d) this.draw2d(this.ctx2d, source, params);
  }

  /** UYVY must be sampled exactly per pixel pair; everything else is filtered. */
  private setFilter(gl: WebGLRenderingContext, filter: number): void {
    if (this.filter === filter) return;
    this.filter = filter;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  }

  private drawGl(gl: WebGLRenderingContext, source: DrawSource, p: DrawParams): void {
    // Another renderer may have used this canvas's context since (a remount): select our own program.
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const position = gl.getAttribLocation(this.program!, 'p');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    const u = this.uniforms;
    if (source.kind === 'element') {
      this.setFilter(gl, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source.element);
      gl.uniform4f(u.format, 0, 0, 0, 0);
    } else if (source.format === 'uyvy') {
      this.setFilter(gl, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, source.width / 2, source.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, source.data);
      gl.uniform4f(u.format, 1, 0, 1, source.height >= 720 ? 1 : 0);
      gl.uniform1f(u.srcWidth, source.width);
    } else {
      this.setFilter(gl, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, source.width, source.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, source.data);
      gl.uniform4f(u.format, 0, isBgrFormat(source.format) ? 1 : 0, isOpaqueFormat(source.format) ? 1 : 0, 0);
    }
    gl.uniform4f(u.crop, p.crop.left, p.crop.top, p.crop.right, p.crop.bottom);
    gl.uniform1f(u.mirror, p.mirror ? 1 : 0);
    gl.uniform3f(u.adjust, p.brightness, p.contrast, p.saturation);
    gl.uniform1f(u.chroma, p.chroma.enabled ? 1 : 0);
    gl.uniform3f(u.keyColor, ...hexToRgb(p.chroma.color));
    gl.uniform3f(u.keyParams, p.chroma.similarity * 0.5, p.chroma.smoothness * 0.5, Math.max(0.0001, p.chroma.spill * 0.5));
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private draw2d(ctx: CanvasRenderingContext2D, source: DrawSource, p: DrawParams): void {
    const image: CanvasImageSource = source.kind === 'element' ? source.element : this.pixelsToCanvas(source);
    const sx = source.width * p.crop.left, sy = source.height * p.crop.top;
    const sw = source.width * (1 - p.crop.left - p.crop.right), sh = source.height * (1 - p.crop.top - p.crop.bottom);
    ctx.save();
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.filter = `brightness(${p.brightness}) contrast(${p.contrast}) saturate(${p.saturation})`;
    if (p.mirror) { ctx.translate(this.canvas.width, 0); ctx.scale(-1, 1); }
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();
  }

  private pixelsToCanvas(source: { format: NdiPixelFormat; data: Uint8Array; width: number; height: number }): HTMLCanvasElement {
    this.scratch ??= document.createElement('canvas');
    const scratch = this.scratch;
    if (scratch.width !== source.width) scratch.width = source.width;
    if (scratch.height !== source.height) scratch.height = source.height;
    // Without WebGL the conversion runs here (slow, but only on machines without a GPU context).
    const rgba = source.format === 'rgba' ? source.data
      : toPreviewRgba(source.format, source.data, source.width, source.height, packedRowBytes(source.format, source.width), source.width, source.height).data;
    const pixels = new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength);
    scratch.getContext('2d')?.putImageData(new ImageData(pixels, source.width, source.height), 0, 0);
    return scratch;
  }

  /**
   * Frees this renderer's GPU resources. The context itself is never lost on purpose: the canvas
   * cannot get a new one, so a later renderer on the same canvas would stay blank (it showed white).
   */
  dispose(): void {
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      gl.deleteTexture(this.texture);
      gl.deleteBuffer(this.buffer);
      gl.deleteProgram(this.program);
      for (const shader of this.shaders) gl.deleteShader(shader);
    }
    this.texture = this.buffer = this.program = null;
    this.shaders = [];
    this.gl = null;
    this.ctx2d = null;
    this.scratch = null;
  }
}
