import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { NdiReceiveHub, type NdiReceiveHubState } from './ndiReceiveHub';

class FakeWorker extends EventEmitter {
  messages: any[] = [];
  ports: any[][] = [];
  terminated = false;
  postMessage(message: any, ports: any[] = []) { this.messages.push(message); this.ports.push(ports); }
  kill() { this.terminated = true; }
  last() { return this.messages.filter((m) => m.type === 'configure').at(-1); }
}

function setup() {
  const workers: FakeWorker[] = [];
  const states: NdiReceiveHubState[] = [];
  const audio: Array<[string, number]> = [];
  let spawns = 0;
  let now = 0;
  const hub = new NdiReceiveHub({
    onState: (s) => states.push(s),
    onAudio: (source, block) => audio.push([source, block.length]),
    onSpawn: () => { spawns++; },
    createProcess: () => { const w = new FakeWorker(); workers.push(w); return w as any; },
    now: () => now,
    lingerMs: 10,
  });
  return { hub, workers, states, audio, spawns: () => spawns, advance: (ms: number) => { now += ms; } };
}

test('no thread runs until something needs NDI', () => {
  const { hub, workers } = setup();
  hub.setPreviews([]);
  hub.setStudioNeeds([], null);
  assert.equal(workers.length, 0);
  hub.setDiscovery(true);
  assert.equal(workers.length, 1);
  assert.deepEqual(workers[0].last(), { type: 'configure', discover: true, watches: [] });
});

test('needs merge into one receiver per source, upgraded to full quality for the studio', () => {
  const { hub, workers } = setup();
  hub.setPreviews([{ name: 'CAM (A)', urlAddress: '1.2.3.4:5961' }, { name: 'CAM (B)' }]);
  hub.setStudioNeeds([{ name: 'CAM (A)' }], { name: 'CAM (B)' });
  const { watches } = workers[0].last();
  assert.deepEqual(watches, [
    { source: { name: 'CAM (A)', urlAddress: '1.2.3.4:5961' }, full: true, preview: 'thumb', audio: false },
    { source: { name: 'CAM (B)' }, full: false, preview: 'thumb', audio: true },
  ]);
});

test('the studio monitor asks for live pictures of the sources it shows', () => {
  const { hub, workers } = setup();
  hub.setPreviews([{ name: 'CAM (A)' }, { name: 'CAM (B)' }], ['CAM (B)', 'NOT LISTED']);
  const { watches } = workers[0].last();
  assert.deepEqual(watches.map((w: any) => [w.source.name, w.preview]), [['CAM (A)', 'thumb'], ['CAM (B)', 'live']]);
});

test('window ports reach only a running process, and every new process asks for them again', () => {
  const { hub, workers, spawns } = setup();
  assert.equal(hub.attach('studio', { id: 1 } as any), false, 'nothing runs yet');
  hub.setDiscovery(true);
  assert.equal(spawns(), 1);
  assert.equal(hub.attach('studio', { id: 2 } as any), true);
  const index = workers[0].messages.findIndex((m) => m.type === 'attach');
  assert.deepEqual(workers[0].messages[index], { type: 'attach', target: 'studio' });
  assert.deepEqual(workers[0].ports[index], [{ id: 2 }]);
  workers[0].emit('exit', 1);
  assert.equal(spawns(), 2, 'a restarted process gets fresh ports');
});

test('names without an address are resolved from discovery', () => {
  const { hub, workers } = setup();
  hub.setDiscovery(true);
  workers[0].emit('message', { type: 'sources', sources: [{ name: 'CAM (A)', urlAddress: '10.0.0.9:5961' }] });
  hub.setStudioNeeds([{ name: 'CAM (A)' }], null);
  assert.equal(workers[0].last().watches[0].source.urlAddress, '10.0.0.9:5961');
});

test('audio is validated before it reaches the mix', () => {
  const { hub, workers, audio } = setup();
  hub.setDiscovery(true);
  const w = workers[0];
  w.emit('message', { type: 'audio', source: 'A', data: new ArrayBuffer(16) });
  w.emit('message', { type: 'audio', source: 'A', data: new ArrayBuffer(6) });
  assert.deepEqual(audio, [['A', 4]]);
});

test('the thread restarts after a crash, at most three times a minute', () => {
  const { hub, workers } = setup();
  hub.setDiscovery(true);
  for (let i = 0; i < 3; i++) workers[i].emit('exit', 1);
  assert.equal(workers.length, 4);
  assert.equal(workers[3].last().discover, true, 'a restarted thread gets the current needs');
  workers[3].emit('exit', 1);
  assert.equal(workers.length, 4);
});

test('a library that cannot load is reported, and retry starts over', () => {
  const { hub, workers, states } = setup();
  hub.setDiscovery(true);
  workers[0].emit('message', { type: 'error', message: 'no NDI', fatal: true });
  assert.equal(states.at(-1)?.available, false);
  assert.ok(workers[0].terminated);
  hub.setPreviews([{ name: 'X' }]);
  assert.equal(workers.length, 1, 'no restart loop after a fatal error');
  hub.retry();
  assert.equal(workers.length, 2);
  assert.equal(states.at(-1)?.available, true);
});

test('the thread lingers briefly after the last need, then stops', async () => {
  const { hub, workers } = setup();
  hub.setDiscovery(true);
  hub.setDiscovery(false);
  assert.deepEqual(workers[0].last(), { type: 'configure', discover: false, watches: [] });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(workers[0].messages.some((m) => m.type === 'stop'));
});
