import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter, once } from 'node:events';
import type dgram from 'node:dgram';
import { PHONE_UNKNOWN_ERROR, PhoneHub } from './phoneHub';
import {
  LINK_AUDIO, LINK_CONTROL, LINK_FLAG_KEY, LINK_HELLO, LINK_STATS, LINK_VIDEO, LinkParser, encodeLinkPacket,
  type PhoneLinkState, type PhoneVideoMessage, type PhoneVideoTarget,
} from '../../shared/phoneLink';

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/** A fake phone: a local TCP server that records the control commands it gets. */
async function fakePhone() {
  const sockets: net.Socket[] = [];
  const commands: unknown[] = [];
  const server = net.createServer((socket) => {
    sockets.push(socket);
    const parser = new LinkParser();
    socket.on('data', (chunk) => {
      for (const p of parser.push(chunk)) if (p.type === LINK_CONTROL) commands.push(JSON.parse(new TextDecoder().decode(p.payload)));
    });
    socket.on('error', () => {});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as net.AddressInfo).port;
  return {
    source: { name: 'Test phone', host: '127.0.0.1', port },
    sockets,
    commands,
    send: (packet: Uint8Array) => sockets.at(-1)!.write(packet),
    close: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  };
}

/** An in-memory known-phones store. */
const knownStore = (initial: string[] = []) => {
  const store = { keys: [...initial], load: () => store.keys, save: (keys: string[]) => { store.keys = [...keys]; } };
  return store;
};

/** A UDP socket that never touches the network. */
function fakeUdp() {
  let queries = 0;
  let closed = false;
  const socket = Object.assign(new EventEmitter(), {
    bind: (_port: number, cb: () => void) => { cb(); return socket; },
    send: () => { queries++; },
    close: () => { closed = true; },
  });
  return {
    create: () => socket as unknown as dgram.Socket,
    get queries() { return queries; },
    get closed() { return closed; },
  };
}

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('connects to the phones in use, routes video and audio, and closes when no longer needed', async () => {
  const phone = await fakePhone();
  const states: PhoneLinkState[] = [];
  const video: Array<[PhoneVideoTarget, PhoneVideoMessage]> = [];
  const audio: Float32Array[] = [];
  const key = `127.0.0.1:${phone.source.port}`;
  const hub = new PhoneHub({ onState: (s) => states.push(s), onVideo: (t, m) => video.push([t, m]), onAudio: (b) => audio.push(b), known: knownStore([key]) });
  try {
    hub.setStudioNeeds([phone.source], key);
    hub.setPreviews([phone.source]);
    await until(() => phone.sockets.length === 1 && !!hub.getState().statuses[key]?.connected);

    phone.send(encodeLinkPacket(LINK_HELLO, json({ name: 'Kadraj (Redmi 13)', video: { codec: 'h264', width: 1920, height: 1080 }, audio: { rate: 48000 } })));
    phone.send(encodeLinkPacket(LINK_STATS, json({ batteryLevel: 80, batteryTemp: 33.5, thermal: 0 })));
    phone.send(encodeLinkPacket(LINK_VIDEO, Uint8Array.from([0, 0, 0, 1, 0x65]), LINK_FLAG_KEY, 42));
    phone.send(encodeLinkPacket(LINK_AUDIO, new Uint8Array(960)));
    await until(() => video.length === 2 && audio.length === 1);

    assert.deepEqual(video.map(([t]) => t).sort(), ['control', 'studio']);
    const [, message] = video[0];
    assert.equal(message.key, key);
    assert.equal(message.keyframe, true);
    assert.equal(message.pts, 42);
    assert.equal(message.width, 1920);
    assert.equal(audio[0].length, 960); // 480 frames × 2 channels
    const status = hub.getState().statuses[key];
    assert.equal(status.height, 1080);
    assert.equal(status.audio, true);
    assert.equal(status.batteryTemp, 33.5);

    hub.requestKeyframe(key);
    hub.sendControl(key, { cmd: 'zoom', value: 2 });
    await until(() => phone.commands.length >= 2);
    assert.deepEqual(phone.commands.slice(-2), [{ cmd: 'keyframe' }, { cmd: 'zoom', value: 2 }]);

    // Audio only goes out for the phone chosen as the studio sound.
    hub.setStudioNeeds([phone.source], null);
    phone.send(encodeLinkPacket(LINK_AUDIO, new Uint8Array(960)));
    phone.send(encodeLinkPacket(LINK_VIDEO, Uint8Array.from([0, 0, 0, 1, 0x41]), 0, 75));
    await until(() => video.length === 4);
    assert.equal(audio.length, 1);

    hub.setStudioNeeds([], null);
    hub.setPreviews([]);
    await until(() => phone.sockets[0].destroyed || phone.sockets[0].readableEnded);
    assert.deepEqual(hub.getState().statuses, {});
  } finally {
    hub.dispose();
    await phone.close();
  }
});

test('a corrupt stream drops the connection and the hub reconnects', async () => {
  const phone = await fakePhone();
  const key = `127.0.0.1:${phone.source.port}`;
  const hub = new PhoneHub({ onState: () => {}, onVideo: () => {}, onAudio: () => {}, known: knownStore([key]) });
  try {
    hub.setPreviews([phone.source]);
    await until(() => phone.sockets.length === 1 && !!hub.getState().statuses[key]?.connected);
    phone.send(new Uint8Array(32)); // no magic
    await until(() => phone.sockets.length === 2, 4000);
    await until(() => !!hub.getState().statuses[key]?.connected);
  } finally {
    hub.dispose();
    await phone.close();
  }
});

test('manual phones are listed', () => {
  const hub = new PhoneHub({ onState: () => {}, onVideo: () => {}, onAudio: () => {} });
  hub.addManual({ name: '10.0.0.5', host: '10.0.0.5', port: 5970 });
  assert.deepEqual(hub.getState().sources, [{ name: '10.0.0.5', host: '10.0.0.5', port: 5970 }]);
  hub.dispose();
});

test('a phone named only by a slide or scene is not connected to until it is known', async () => {
  const phone = await fakePhone();
  const key = `127.0.0.1:${phone.source.port}`;
  const udp = fakeUdp();
  const known = knownStore();
  const hub = new PhoneHub({ onState: () => {}, onVideo: () => {}, onAudio: () => {}, known, createUdp: udp.create });
  try {
    // A slide from a shared .gpres names this address: wait and look for it on the network, but do not connect.
    hub.setSlideNeeds([phone.source]);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(phone.sockets.length, 0);
    assert.equal(hub.getState().statuses[key]?.error, PHONE_UNKNOWN_ERROR);
    assert.ok(udp.queries > 0, 'discovery runs to find the phone');

    // The user adds it by address: now it connects, discovery stops, and it is remembered.
    hub.addManual(phone.source);
    await until(() => phone.sockets.length === 1 && !!hub.getState().statuses[key]?.connected);
    assert.equal(udp.closed, true);
    assert.deepEqual(known.keys, [key]);
  } finally {
    hub.dispose();
    await phone.close();
  }
});

test('phones known from an earlier launch connect at once', async () => {
  const phone = await fakePhone();
  const key = `127.0.0.1:${phone.source.port}`;
  const hub = new PhoneHub({ onState: () => {}, onVideo: () => {}, onAudio: () => {}, known: knownStore([key]), createUdp: fakeUdp().create });
  try {
    hub.setSlideNeeds([phone.source]);
    await until(() => phone.sockets.length === 1 && !!hub.getState().statuses[key]?.connected);
  } finally {
    hub.dispose();
    await phone.close();
  }
});
