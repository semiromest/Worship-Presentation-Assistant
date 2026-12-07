/**
 * Finding ffmpeg, checking which H.264 encoders really work on this machine, and the key test.
 *
 * Order: the user's own binary (Settings), the one shipped with the app (resources/ffmpeg, an LGPL
 * build: no x264), then ffmpeg on PATH. A GPL build is used when the user installed it themselves;
 * the app never ships one.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { LiveEncoder, LiveFfmpegInfo, LiveTestResult } from '../../shared/liveStream';
import { classifyError, errorDetail, parseEncoders, parseVersion, probeArgs, redact, testArgs } from './ffmpegArgs';
import { FlvParser } from './flvRelay';
import { parseTarget, RtmpError, RtmpPublisher, type ConnectFn } from './rtmpClient';

const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

/** Where a shipped ffmpeg lives: packaged → resources/ffmpeg, development → resources/ffmpeg/<platform>-<arch>. */
export function bundledFfmpegPaths(resourcesPath: string | undefined, appRoot: string): string[] {
  const list: string[] = [];
  if (resourcesPath) list.push(path.join(resourcesPath, 'ffmpeg', exe));
  list.push(path.join(appRoot, 'resources', 'ffmpeg', `${process.platform}-${process.arch}`, exe));
  return list;
}

/** Encoders 'auto' tries, best first, on this OS. */
export function encoderCandidates(platform: NodeJS.Platform = process.platform): LiveEncoder[] {
  if (platform === 'win32') return ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'libopenh264', 'libx264'];
  if (platform === 'darwin') return ['h264_videotoolbox', 'libopenh264', 'libx264'];
  return ['h264_nvenc', 'h264_qsv', 'libopenh264', 'libx264'];
}

function run(file: string, args: string[], timeout: number): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** The first candidate that runs, with its version and licence. */
export async function locateFfmpeg(candidates: string[]): Promise<{ path: string; version?: string; license?: LiveFfmpegInfo['license'] } | null> {
  for (const file of candidates) {
    if (!file) continue;
    if (path.isAbsolute(file) && !fs.existsSync(file)) continue;
    const result = await run(file, ['-hide_banner', '-version'], 5000);
    if (result.ok && /ffmpeg version/.test(result.stdout)) return { path: file, ...parseVersion(result.stdout) };
  }
  return null;
}

/** Opens each candidate encoder once (a GPU without NVENC, an old driver or a build without QSV fails here). */
export async function probeEncoders(ffmpeg: string, candidates = encoderCandidates()): Promise<Pick<LiveFfmpegInfo, 'encoders' | 'encoderErrors'>> {
  const listed = parseEncoders((await run(ffmpeg, ['-hide_banner', '-encoders'], 8000)).stdout);
  const encoders: LiveEncoder[] = [];
  const encoderErrors: Partial<Record<LiveEncoder, string>> = {};
  for (const encoder of candidates) {
    if (!listed.has(encoder)) continue;
    const result = await run(ffmpeg, probeArgs(encoder), 15_000);
    if (result.ok) encoders.push(encoder);
    else encoderErrors[encoder] = errorDetail(result.stderr) || 'failed';
  }
  return { encoders, encoderErrors };
}

/**
 * Sends a few seconds of black to the server with our publisher: ok when the server accepted the stream
 * and kept it until the end. The key never reaches the ffmpeg command line.
 */
export function testPublish(
  ffmpeg: string, server: string, key: string, encoder: LiveEncoder,
  options: { timeoutMs?: number; vertical?: boolean; connect?: ConnectFn } = {},
): Promise<LiveTestResult> {
  return new Promise((resolve) => {
    let done = false;
    let proc: ChildProcess | null = null;
    let publisher: RtmpPublisher;
    const finish = (result: LiveTestResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { proc?.kill(); } catch { /* gone */ }
      try { publisher?.close(); } catch { /* gone */ }
      resolve(result);
    };
    const failed = (error: RtmpError) => finish({ ok: false, error: error.code, detail: redact(error.message, [key]) || undefined });
    const timer = setTimeout(() => failed(new RtmpError('network', 'Connection timed out')), options.timeoutMs ?? 30_000);
    try { publisher = new RtmpPublisher(parseTarget(server, key), { connect: options.connect }); }
    catch (error) { failed(error instanceof RtmpError ? error : new RtmpError('protocol', String(error))); return; }
    publisher.on('error', failed);
    publisher.on('publishing', () => {
      const parser = new FlvParser();
      let stderr = '';
      proc = spawn(ffmpeg, testArgs(encoder, 4, options.vertical), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      proc.stdout?.on('data', (chunk: Buffer) => {
        try { for (const tag of parser.push(chunk)) publisher.sendTag(tag.type, tag.timestamp, tag.raw.subarray(11, tag.raw.length - 4)); }
        catch (error) { failed(new RtmpError('encoder', String((error as Error).message))); }
      });
      proc.stderr?.setEncoding('utf8');
      proc.stderr?.on('data', (chunk: string) => { if (stderr.length < 32_000) stderr += chunk; });
      proc.on('error', (error) => finish({ ok: false, error: 'ffmpeg-missing', detail: errorDetail(error.message, [key]) }));
      proc.on('exit', (code) => {
        if (code !== 0) { finish({ ok: false, error: classifyError(stderr) === 'unknown' ? 'encoder' : classifyError(stderr), detail: errorDetail(stderr, [key]) || undefined }); return; }
        // Everything sent; a server that rejects the stream after the first data does it within a second.
        const started = Date.now();
        const settle = setInterval(() => {
          if (done) { clearInterval(settle); return; }
          if (publisher.queued === 0 && Date.now() - started >= 1000) { clearInterval(settle); finish({ ok: true }); }
          else if (Date.now() - started > 10_000) { clearInterval(settle); failed(new RtmpError('network', 'The server stopped reading')); }
        }, 100);
      });
    });
    publisher.start();
  });
}
