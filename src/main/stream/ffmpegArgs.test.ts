import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyError, encoderArgs, errorDetail, parseEncoders, parseVersion, ProgressParser, redact, retryDelayMs, testArgs, videoCodecArgs,
  type EncodeSettings,
} from './ffmpegArgs';
import { LIVE_ENCODERS } from '../../shared/liveStream';

const base: EncodeSettings = { encoder: 'h264_mf', inputWidth: 1920, inputHeight: 1080, outputs: [{ width: 1920, height: 1080, layout: 'landscape' }], fps: 30, videoKbps: 6000, audioKbps: 160, profile: 'high' };
const arg = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

test('encoder reads BGRA from stdin and sound from fd 3, writes FLV to stdout', () => {
  const args = encoderArgs(base);
  assert.deepEqual(args.slice(args.indexOf('-f'), args.indexOf('-f') + 2), ['-f', 'rawvideo']);
  assert.equal(arg(args, '-pix_fmt'), 'bgra');
  assert.equal(arg(args, '-s'), '1920x1080');
  assert.ok(args.includes('pipe:0') && args.includes('pipe:3'));
  assert.equal(args.at(-1), 'pipe:1');
  assert.equal(args.at(-4), 'flv');
  assert.equal(arg(args, '-c:a'), 'aac');
  assert.equal(arg(args, '-b:a'), '160k');
});

test('every encoder: CBR bitrate and a keyframe every 2 seconds', () => {
  for (const encoder of LIVE_ENCODERS) {
    const args = videoCodecArgs({ ...base, encoder, height: 1080 });
    assert.equal(arg(args, '-c:v'), encoder);
    assert.equal(arg(args, '-g'), '60', encoder);
    assert.equal(arg(args, '-b:v'), '6000k', encoder);
    assert.equal(arg(args, '-maxrate'), '6000k', encoder);
  }
});

test('scales only when the encoded size differs, and uses NV12 for hardware, yuv420p for software', () => {
  assert.equal(arg(encoderArgs(base), '-filter_complex'), '[0:v]format=nv12[v0]');
  assert.equal(arg(encoderArgs({ ...base, outputs: [{ width: 1280, height: 720, layout: 'landscape' }] }), '-filter_complex'), '[0:v]scale=1280:720:flags=bicubic,format=nv12[v0]');
  assert.equal(arg(encoderArgs({ ...base, encoder: 'libx264' }), '-filter_complex'), '[0:v]format=yuv420p[v0]');
});

test('landscape and 9:16 from one encode: split frames, second picture to fd 4, both with sound', () => {
  const args = encoderArgs({ ...base, outputs: [{ width: 1920, height: 1080, layout: 'landscape' }, { width: 1080, height: 1920, layout: 'blur' }] });
  const graph = arg(args, '-filter_complex');
  assert.ok(graph.startsWith('[0:v]split=2[v0in][v1in];[v0in]format=nv12[v0];[v1in]split=2'), graph);
  assert.match(graph, /boxblur/);
  assert.ok(graph.endsWith('overlay=(W-w)/2:(H-h)/2,format=nv12[v1]'), graph);
  assert.deepEqual(args.filter((a) => a.startsWith('pipe:')), ['pipe:2', 'pipe:0', 'pipe:3', 'pipe:1', 'pipe:4']);
  assert.deepEqual(args.flatMap((a, i) => (a === '-map' ? [args[i + 1]] : [])), ['[v0]', '1:a', '[v1]', '1:a']);
  assert.equal(args.filter((a) => a === '-c:v').length, 2);
});

test('9:16 layouts: fit pads with black, crop cuts the middle', () => {
  const only = (layout: 'fit' | 'crop') => arg(encoderArgs({ ...base, outputs: [{ width: 720, height: 1280, layout }] }), '-filter_complex');
  assert.equal(only('fit'), '[0:v]scale=720:-2:flags=bicubic,pad=720:1280:(ow-iw)/2:(oh-ih)/2:black,format=nv12[v0]');
  assert.equal(only('crop'), '[0:v]crop=trunc(ih*720/1280/2)*2:ih,scale=720:1280:flags=bicubic,format=nv12[v0]');
  assert.equal(arg(testArgs('h264_mf', 3, true), '-i'), 'color=c=black:s=360x640:r=30');
});

test('key test sends black and silence for a few seconds', () => {
  const args = testArgs('h264_mf', 3);
  assert.equal(arg(args, '-t'), '3');
  assert.equal(args.at(-1), 'pipe:1', 'FLV goes to our publisher: no URL, no key on the command line');
  assert.ok(args.some((a) => a.startsWith('anullsrc')));
});

test('redact hides keys and every rtmp path', () => {
  const key = 'abcd-1234-efgh-5678';
  assert.equal(redact(`failed rtmps://live-api-s.facebook.com:443/rtmp/${key}: I/O error`), 'failed rtmps://live-api-s.facebook.com:443/•••• I/O error');
  assert.equal(redact(`key ${key} rejected`, [key]), 'key •••• rejected');
  assert.equal(redact('[tls] rtmp://host/app/xyz', []), '[tls] rtmp://host/••••');
});

test('classifies errors', () => {
  assert.equal(classifyError('Server error: NetStream.Publish.BadName'), 'auth');
  assert.equal(classifyError('HTTP error 403 Forbidden'), 'auth');
  assert.equal(classifyError('Protocol not found'), 'protocol');
  assert.equal(classifyError('[tls @ 0] Error in the pull function. TLS handshake failed'), 'tls');
  assert.equal(classifyError('Driver does not support the required nvenc API version'), 'encoder');
  assert.equal(classifyError('Connection to tcp://x:1935 failed: Connection refused'), 'network');
  assert.equal(classifyError('Error writing trailer: Broken pipe'), 'network');
  assert.equal(classifyError('something else'), 'unknown');
});

test('errorDetail picks the error line and never leaks the key', () => {
  const text = 'frame=10\nprogress=continue\n[rtmp] rtmps://h/app/SECRETKEY: Input/output error\n';
  const detail = errorDetail(text, ['SECRETKEY']);
  assert.match(detail, /Input\/output error/);
  assert.doesNotMatch(detail, /SECRETKEY/);
});

test('retry delays grow to 30 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(retryDelayMs), [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('progress parser collects blocks and keeps other lines', () => {
  const blocks: unknown[] = [];
  const p = new ProgressParser((b) => blocks.push(b));
  p.push('frame=30\nfps=30.0\nbitr');
  p.push('ate=6012.3kbits/s\ntotal_size=1000\nout_time_us=1000000\nspeed=1.01x\n[aac] warn line\nprogress=continue\n');
  assert.deepEqual(blocks, [{ frame: 30, fps: 30, kbps: 6012.3, totalSize: 1000, outTimeMs: 1000, speed: 1.01, progress: 'continue' }]);
  assert.equal(p.errors, '[aac] warn line');
  p.push('bitrate=N/A\nprogress=continue\n');
  assert.deepEqual(blocks[1], { progress: 'continue' });
});

test('version and licence from ffmpeg -version', () => {
  assert.deepEqual(parseVersion('ffmpeg version 7.1-lgpl Copyright\nconfiguration: --enable-nvenc --enable-amf\n'), { version: '7.1-lgpl', license: 'lgpl' });
  assert.equal(parseVersion('ffmpeg version x\nconfiguration: --enable-gpl --enable-libx264\n').license, 'gpl');
  assert.equal(parseVersion('ffmpeg version x\nconfiguration: --enable-gpl --enable-nonfree\n').license, 'nonfree');
});

test('encoder list parsing', () => {
  const list = parseEncoders(' V....D libx264              libx264 H.264\n V..... h264_qsv             H.264 QSV\n A....D aac                  AAC\n');
  assert.deepEqual([...list], ['libx264', 'h264_qsv']);
});

test('a host that does not resolve is a network error, with the resolver line as detail', () => {
  const text = '[tcp @ 000001f49bd67e40] Failed to resolve hostname no-such-host.invalid: The name does not resolve\n[rtmps @ 000001f49bd68b40] Cannot open connection tls://no-such-host.invalid:443\nError opening output files: I/O error\n';
  assert.equal(classifyError(text), 'network');
  assert.match(errorDetail(text), /Failed to resolve hostname/);
  assert.equal(classifyError('[tls @ 0000] TLS handshake failed'), 'tls');
});

test('encoder failures show the cause, not ffmpeg follow-up lines', () => {
  const nvenc = '[h264_nvenc @ 00000284fc03fb80] Driver does not support the required nvenc API version. Required: 13.0 Found: 12.2\n[vost#0:0/h264_nvenc @ 0000] [enc:h264_nvenc @ 0000] Error while opening encoder - maybe incorrect parameters such as bit_rate\n[vf#0:0 @ 00000284fc03f8c0] Terminating thread with return code -40 (Function not implemented)\n';
  assert.equal(errorDetail(nvenc), 'Driver does not support the required nvenc API version. Required: 13.0 Found: 12.2');
  const qsv = '[h264_qsv @ 00000186c8a2fb40] Error creating a MFX session: -9.\n[vf#0:0 @ 0000] Task finished with error code: -1313558101 (Unknown error occurred)\n';
  assert.equal(errorDetail(qsv), 'Error creating a MFX session: -9.');
  assert.equal(errorDetail('[AVHWDeviceContext @ 00000202667df940] DLL amfrt64.dll failed to open\n'), 'DLL amfrt64.dll failed to open');
});
