import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { decodeAmf0, encodeAmf0, type AmfValue } from './amf0';
import {
  ChunkReader, encodeChunks, MSG_AUDIO, MSG_COMMAND_AMF0, MSG_DATA_AMF0, MSG_SET_CHUNK_SIZE, MSG_USER_CONTROL, MSG_VIDEO, MSG_WINDOW_ACK_SIZE,
  parseTarget, RtmpError, RtmpPublisher, socketError, statusError, type RtmpMessage,
} from './rtmpClient';

test('AMF0 round trip', () => {
  const values: AmfValue[] = ['connect', 1, { app: 'live2', n: 2.5, ok: true, nested: { x: null } }, null, [1, 'a'], 'ü'.repeat(3)];
  assert.deepEqual(decodeAmf0(encodeAmf0(...values)), values);
});

test('server URL + key → app, tcUrl and stream name (like ffmpeg)', () => {
  assert.deepEqual(parseTarget('rtmps://a.rtmps.youtube.com:443/live2', 'abcd-efgh'), {
    secure: true, host: 'a.rtmps.youtube.com', port: 443, app: 'live2', tcUrl: 'rtmps://a.rtmps.youtube.com:443/live2', stream: 'abcd-efgh',
  });
  const fb = parseTarget('rtmps://live-api-s.facebook.com:443/rtmp/', 'FB-1-0-Ab?s_bl=1&a=x');
  assert.deepEqual([fb.app, fb.tcUrl, fb.stream], ['rtmp', 'rtmps://live-api-s.facebook.com:443/rtmp', 'FB-1-0-Ab?s_bl=1&a=x']);
  const custom = parseTarget('rtmp://10.0.0.5/live/sub', 'k');
  assert.deepEqual([custom.secure, custom.port, custom.app, custom.stream], [false, 1935, 'live', 'sub/k']);
  assert.equal(parseTarget('rtmps://x.example', 'k').port, 443);
  assert.throws(() => parseTarget('http://x/live', 'k'), RtmpError);
});

test('chunks: a message split by chunk size and read back across odd read boundaries, with extended timestamps', () => {
  const body = Buffer.alloc(10_000, 7);
  const wire = Buffer.concat([
    encodeChunks(4, MSG_AUDIO, 1, 100, Buffer.from([1, 2, 3]), 128),
    encodeChunks(6, MSG_VIDEO, 1, 0x1234567, body, 128),
  ]);
  const reader = new ChunkReader();
  const got: RtmpMessage[] = [];
  for (let i = 0; i < wire.length; i += 37) got.push(...reader.push(wire.subarray(i, i + 37)));
  assert.deepEqual(got.map((m) => [m.type, m.streamId, m.timestamp, m.body.length]), [[MSG_AUDIO, 1, 100, 3], [MSG_VIDEO, 1, 0x1234567, 10_000]]);
  assert.ok(got[1].body.equals(body));
});

test('chunk reader: fmt 1/2/3 headers reuse the previous fields and add deltas', () => {
  const r = new ChunkReader();
  const fmt0 = Buffer.from([0x04, 0, 0, 10, 0, 0, 2, 8, 1, 0, 0, 0, 0xaa, 0xbb]);
  const fmt2 = Buffer.from([0x84, 0, 0, 5, 0xcc, 0xdd]);
  const fmt3 = Buffer.from([0xc4, 0xee, 0xff]);
  const msgs = r.push(Buffer.concat([fmt0, fmt2, fmt3]));
  assert.deepEqual(msgs.map((m) => [m.timestamp, m.body.toString('hex')]), [[10, 'aabb'], [15, 'ccdd'], [20, 'eeff']]);
});

test('errors in the app\'s terms', () => {
  const t = { host: 'no-such.invalid', port: 443 };
  assert.equal(socketError(Object.assign(new Error('x'), { code: 'ENOTFOUND' }), t).message, 'Failed to resolve hostname no-such.invalid');
  assert.equal(socketError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), t).code, 'network');
  assert.equal(socketError(Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }), t).code, 'tls');
  assert.equal(statusError({ level: 'error', code: 'NetStream.Publish.BadName', description: 'Invalid key' }, '').code, 'auth');
  assert.equal(statusError({ level: 'error', code: 'NetStream.Publish.Failed' }, '').code, 'unknown');
});

// ─── A tiny RTMP server: just enough of the server side to check what the publisher sends ──────

interface FakeServerOptions {
  /** onStatus code for publish (default NetStream.Publish.Start). */
  publishCode?: string;
  /** Refuse connect with _error. */
  rejectConnect?: boolean;
  /** Hang up on publish without a word (how the platforms refuse a wrong key). */
  hangUpOnPublish?: boolean;
}

async function fakeServer(options: FakeServerOptions = {}) {
  const log: { commands: AmfValue[][]; media: RtmpMessage[]; pongs: number; chunkSize: number; acks: number; closed: boolean } = { commands: [], media: [], pongs: 0, chunkSize: 128, acks: 0, closed: false };
  const server = net.createServer((socket) => {
    let hs = Buffer.alloc(0);
    let stage = 0;
    const reader = new ChunkReader();
    const send = (csid: number, type: number, streamId: number, body: Buffer) => socket.write(encodeChunks(csid, type, streamId, 0, body, 64));
    const reply = (...values: AmfValue[]) => send(3, MSG_COMMAND_AMF0, 0, encodeAmf0(...values));
    socket.on('data', (data) => {
      if (stage < 2) {
        hs = Buffer.concat([hs, data]);
        if (stage === 0 && hs.length >= 1537) {
          assert.equal(hs[0], 3);
          const s1 = Buffer.alloc(1536, 1);
          socket.write(Buffer.concat([Buffer.from([3]), s1, hs.subarray(1, 1537)]));
          hs = hs.subarray(1537);
          stage = 1;
        }
        if (stage === 1 && hs.length >= 1536) {
          assert.ok(hs.subarray(0, 1536).equals(Buffer.alloc(1536, 1)), 'C2 echoes S1');
          data = hs.subarray(1536);
          stage = 2;
          // Small chunks from the server side, a window size and a ping: the client must cope with all of them.
          const size = Buffer.alloc(4); size.writeUInt32BE(64); socket.write(encodeChunks(2, MSG_SET_CHUNK_SIZE, 0, 0, size));
          const win = Buffer.alloc(4); win.writeUInt32BE(5000); socket.write(encodeChunks(2, MSG_WINDOW_ACK_SIZE, 0, 0, win, 64));
          const ping = Buffer.from([0, 6, 0, 0, 0, 42]); socket.write(encodeChunks(2, MSG_USER_CONTROL, 0, 0, ping, 64));
          if (!data.length) return;
        } else return;
      }
      for (const m of reader.push(data)) {
        if (m.type === MSG_SET_CHUNK_SIZE) log.chunkSize = m.body.readUInt32BE(0);
        else if (m.type === 3) log.acks++;
        else if (m.type === MSG_USER_CONTROL && m.body.readUInt16BE(0) === 7) log.pongs++;
        else if (m.type === MSG_COMMAND_AMF0) {
          const v = decodeAmf0(m.body);
          log.commands.push(v);
          const [name, tx] = v;
          if (name === 'connect') {
            if (options.rejectConnect) reply('_error', tx, null, { level: 'error', code: 'NetConnection.Connect.Rejected', description: 'Authentication failed' });
            else reply('_result', tx, { fmsVer: 'FMS/3,0,1,123' }, { level: 'status', code: 'NetConnection.Connect.Success' });
          } else if (name === 'createStream') reply('_result', tx, null, 1);
          else if (name === 'publish' && options.hangUpOnPublish) socket.destroy();
          else if (name === 'publish') {
            const code = options.publishCode ?? 'NetStream.Publish.Start';
            send(5, MSG_COMMAND_AMF0, 1, encodeAmf0('onStatus', 0, null, { level: code.endsWith('Start') ? 'status' : 'error', code, description: `${v[3]} …` }));
          }
        } else log.media.push(m);
      }
    });
    socket.on('close', () => { log.closed = true; });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return { log, url: `rtmp://127.0.0.1:${port}/live`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const once = <T = unknown>(emitter: RtmpPublisher, event: string) => new Promise<T>((resolve) => emitter.once(event, resolve as never));
const until = async (check: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); } };

test('publishes to an RTMP server: connect, createStream, publish, then metadata, audio and video', async () => {
  const srv = await fakeServer();
  const pub = new RtmpPublisher(parseTarget(srv.url, 'MY-KEY-1'));
  pub.start();
  await once(pub, 'publishing');
  const big = Buffer.alloc(20_000, 3);
  pub.sendTag(MSG_DATA_AMF0, 0, encodeAmf0('onMetaData', { width: 1920 }));
  pub.sendTag(MSG_VIDEO, 0, big);
  pub.sendTag(MSG_AUDIO, 21, Buffer.from([0xaf, 1, 9]));
  await until(() => srv.log.media.length === 3);
  const names = srv.log.commands.map((c) => c[0]);
  assert.deepEqual(names, ['connect', 'releaseStream', 'FCPublish', 'createStream', 'publish']);
  const connect = srv.log.commands[0][2] as Record<string, AmfValue>;
  assert.deepEqual([connect.app, connect.tcUrl, connect.type], ['live', srv.url, 'nonprivate']);
  assert.deepEqual(srv.log.commands[4].slice(3), ['MY-KEY-1', 'live']);
  assert.equal(srv.log.chunkSize, 4096);
  assert.equal(srv.log.pongs, 1, 'answers the ping');
  const [meta, video, audio] = srv.log.media;
  assert.deepEqual(decodeAmf0(meta.body), ['@setDataFrame', 'onMetaData', { width: 1920 }]);
  assert.deepEqual([video.type, video.streamId, video.timestamp, video.body.length], [MSG_VIDEO, 1, 0, 20_000]);
  assert.ok(video.body.equals(big));
  assert.deepEqual([audio.type, audio.timestamp], [MSG_AUDIO, 21]);
  pub.close();
  await until(() => srv.log.closed);
  assert.deepEqual(srv.log.commands.slice(5).map((c) => c[0]), ['FCUnpublish', 'deleteStream'], 'ends the broadcast cleanly');
  await srv.close();
});

test('a wrong key: the server\'s BadName becomes an auth error', async () => {
  const srv = await fakeServer({ publishCode: 'NetStream.Publish.BadName' });
  const pub = new RtmpPublisher(parseTarget(srv.url, 'WRONG'));
  pub.start();
  const error = await once<RtmpError>(pub, 'error');
  assert.equal(error.code, 'auth');
  assert.match(error.message, /BadName/);
  await srv.close();
});

test('a refused connect is an auth error; a closed port is a network error', async () => {
  const srv = await fakeServer({ rejectConnect: true });
  const pub = new RtmpPublisher(parseTarget(srv.url, 'K'));
  pub.start();
  assert.equal((await once<RtmpError>(pub, 'error')).code, 'auth');
  await srv.close();
  const dead = new RtmpPublisher(parseTarget(srv.url, 'K'));
  dead.start();
  const error = await once<RtmpError>(dead, 'error');
  assert.equal(error.code, 'network');
  assert.match(error.message, /Connection refused/);
});

test('a server that is not RTMP is a protocol error', async () => {
  const server = net.createServer((s) => s.on('data', () => s.write(Buffer.alloc(3073, 0x48))));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const pub = new RtmpPublisher(parseTarget(`rtmp://127.0.0.1:${(server.address() as net.AddressInfo).port}/live`, 'K'));
  pub.start();
  assert.equal((await once<RtmpError>(pub, 'error')).code, 'protocol');
  await new Promise<void>((r) => server.close(() => r()));
});

test('a server that hangs up on publish: wrong or expired key (marked, so a live stream retries instead)', async () => {
  const srv = await fakeServer({ hangUpOnPublish: true });
  const pub = new RtmpPublisher(parseTarget(srv.url, 'EXPIRED'));
  pub.start();
  const error = await once<RtmpError>(pub, 'error');
  assert.deepEqual([error.code, error.afterPublish], ['auth', true]);
  assert.match(error.message, /wrong or has expired/);
  await srv.close();
});

test('an IPv6 connection stuck in the handshake is retried over IPv4', async () => {
  const srv = await fakeServer();
  const families: (number | undefined)[] = [];
  let stuck: net.Socket | null = null;
  const port = Number(new URL(srv.url.replace('rtmp:', 'http:')).port);
  const pub = new RtmpPublisher(parseTarget(srv.url, 'K'), {
    ipv6StallMs: 50,
    connect: (_t, family) => {
      families.push(family);
      if (family === 4) return net.connect({ host: '127.0.0.1', port });
      // Opens, then nothing comes back: a black-holed IPv6 path.
      const blackhole = net.createServer(() => {});
      const socket = new net.Socket();
      blackhole.listen(0, '127.0.0.1', () => { socket.connect((blackhole.address() as net.AddressInfo).port, '127.0.0.1'); });
      socket.on('close', () => blackhole.close());
      Object.defineProperty(socket, 'remoteFamily', { get: () => 'IPv6' });
      stuck = socket;
      return socket;
    },
  });
  pub.start();
  await once(pub, 'publishing');
  assert.deepEqual(families, [undefined, 4]);
  assert.equal((stuck as net.Socket | null)?.destroyed, true);
  pub.close();
  await srv.close();
});
