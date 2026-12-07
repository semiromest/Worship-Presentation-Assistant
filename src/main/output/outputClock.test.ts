import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OutputClock } from './outputClock';

test('repeats the last frame on static slides', () => {
  const clock = new OutputClock<string>();
  assert.equal(clock.tick(), null, 'nothing to send before the first paint');
  clock.push('a');
  for (let i = 0; i < 5; i++) { assert.equal(clock.tick(), 'a'); clock.done(true); }
  assert.equal(clock.sent, 5);
  assert.equal(clock.repeated, 4);
});

test('frame delay bounds burst retention and keeps the latest frames', async () => {
  const { FrameDelay } = await import('./outputClock');
  const delay = new FrameDelay<number>(100, 4);
  for (let i = 0; i < 1000; i++) delay.push(i, i);
  assert.equal(delay.release(1095), null, 'over-capacity old frames are discarded');
  assert.equal(delay.release(1096), 996);
  assert.equal(delay.release(1100), 999);
});

test('a busy sender drops ticks instead of queueing them', () => {
  const clock = new OutputClock<string>();
  clock.push('a');
  assert.equal(clock.tick(), 'a');
  clock.push('b');
  clock.push('c');
  assert.equal(clock.tick(), null);
  assert.equal(clock.tick(), null);
  assert.equal(clock.dropped, 2);
  clock.done(true);
  assert.equal(clock.tick(), 'c', 'only the newest frame survives');
  clock.done(false);
  assert.equal(clock.sent, 1, 'failed sends are not counted');
});

test('clear stops output until the next paint', () => {
  const clock = new OutputClock<string>();
  clock.push('a');
  clock.clear();
  assert.equal(clock.tick(), null);
});

test('frame delay releases frames once they are old enough, newest first-due wins', async () => {
  const { FrameDelay } = await import('./outputClock');
  const delay = new FrameDelay<string>(33);
  delay.push('a', 0);
  delay.push('b', 10);
  assert.equal(delay.release(20), null);
  assert.equal(delay.release(40), 'a');
  assert.equal(delay.release(50), 'b');
  assert.equal(delay.release(100), null, 'nothing new: the clock keeps repeating the last frame');
  delay.push('c', 100); delay.push('d', 101);
  assert.equal(delay.release(200), 'd', 'a late tick skips straight to the newest due frame');
});

test('paced mode evens out paint jitter and repeats only after a gap', () => {
  const clock = new OutputClock<number>();
  const period = 33, repeat = 100;
  assert.equal(clock.tickPaced(0, period, repeat), null, 'nothing before the first paint');
  // Paints of an even 30 fps source, arriving up to 15 ms early or late.
  const jitter = [0, 15, -15, 10, -12, 14, -8, 0, 15, -15, 5, -5, 12, -14, 0, 9];
  const sends: number[] = [];
  let next = 0;
  for (let t = 0; t <= 700; t++) {
    if (next < jitter.length && t === Math.max(0, Math.round(next * 33.3 + jitter[next]))) clock.push(next++, t);
    const frame = clock.tickPaced(t, period, repeat);
    if (frame !== null) { sends.push(t); clock.done(true); }
  }
  assert.equal(clock.sent - clock.repeated, jitter.length, 'every frame is sent once');
  assert.equal(clock.overwritten, 0);
  const gaps = sends.slice(1, jitter.length).map((t, i) => t - sends[i]);
  assert.ok(gaps.every((g) => g >= 31 && g <= 36), `even spacing: ${gaps.join(',')}`);
  assert.ok(clock.repeated >= 1, 'a still picture is repeated after the repeat time');
});

test('paced mode bounds latency and sends one frame at a time', () => {
  const clock = new OutputClock<string>();
  clock.push('a', 0);
  assert.equal(clock.tickPaced(1, 33, 100), null, 'held half a period');
  assert.equal(clock.tickPaced(18, 33, 100), 'a');
  for (const f of ['b', 'c', 'd', 'e']) clock.push(f, 20);
  assert.equal(clock.overwritten, 1, 'the queue keeps three frames at most');
  assert.equal(clock.tickPaced(60, 33, 100), null, 'one send in flight at a time');
  clock.done(true);
  assert.equal(clock.tickPaced(60, 33, 100), 'd', 'a backlog skips ahead to one frame behind');
  assert.equal(clock.overwritten, 2);
});
