import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_GO_LIVE_PLAN, endGoLive, goLiveIssues, loadGoLivePlan, runGoLive, saveGoLivePlan, type GoLiveDeps } from './goLive';
import { DEFAULT_LIVE_SETTINGS, IDLE_LIVE_STATUS, type LiveDestination, type LiveStreamSettings } from '../shared/liveStream';

const memory = () => { const map = new Map<string, string>(); return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } }; };

const destination = (id: string, extra: Partial<LiveDestination> = {}): LiveDestination => ({
  id, platform: 'youtube', name: id, server: 'rtmps://a.rtmps.youtube.com:443/live2', enabled: true, vertical: false, hasKey: true, keyHint: '1234', ...extra,
});
const settings = (destinations: LiveDestination[]): LiveStreamSettings => ({ ...DEFAULT_LIVE_SETTINGS, destinations });

test('the plan is remembered, and a broken or partial saved plan falls back to the defaults', () => {
  const storage = memory();
  assert.deepEqual(loadGoLivePlan(storage), DEFAULT_GO_LIVE_PLAN);
  saveGoLivePlan({ stream: true, projection: false, stopProjectionOnEnd: true }, storage);
  assert.deepEqual(loadGoLivePlan(storage), { stream: true, projection: false, stopProjectionOnEnd: true });
  storage.setItem('goLivePlan', '{"projection":"yes"');
  assert.deepEqual(loadGoLivePlan(storage), DEFAULT_GO_LIVE_PLAN);
  storage.setItem('goLivePlan', '{"projection":false}');
  assert.deepEqual(loadGoLivePlan(storage), { ...DEFAULT_GO_LIVE_PLAN, projection: false });
});

test('issues are found before anything starts', () => {
  const ctx = { supported: true, ffmpegFound: true };
  assert.deepEqual(goLiveIssues({ ...DEFAULT_GO_LIVE_PLAN, stream: false, projection: false }, { ...ctx, settings: settings([]) }), [{ code: 'nothing' }]);
  assert.deepEqual(goLiveIssues({ ...DEFAULT_GO_LIVE_PLAN, stream: false }, { ...ctx, supported: false, settings: null }), []);
  assert.deepEqual(goLiveIssues(DEFAULT_GO_LIVE_PLAN, { ...ctx, supported: false, settings: null }), [{ code: 'stream-unavailable' }]);
  assert.deepEqual(goLiveIssues(DEFAULT_GO_LIVE_PLAN, { ...ctx, settings: settings([destination('a', { enabled: false })]) }), [{ code: 'no-destinations' }]);
  assert.deepEqual(
    goLiveIssues(DEFAULT_GO_LIVE_PLAN, { supported: true, ffmpegFound: false, settings: settings([destination('a'), destination('b', { hasKey: false })]) }),
    [{ code: 'no-key', destinationId: 'b' }, { code: 'ffmpeg-missing' }],
  );
  // Still checking for ffmpeg: not reported yet.
  assert.deepEqual(goLiveIssues(DEFAULT_GO_LIVE_PLAN, { supported: true, ffmpegFound: null, settings: settings([destination('a')]) }), []);
});

function fakeDeps(overrides: Partial<GoLiveDeps> = {}) {
  const open = new Set<string>();
  let projection = false;
  const calls: string[] = [];
  const deps: GoLiveDeps = {
    source: 'virtual:studio',
    isOutputOpen: (id) => open.has(id),
    openOutput: async (id) => { calls.push(`open ${id}`); open.add(id); },
    startStream: async () => { calls.push('stream'); return { ...IDLE_LIVE_STATUS, starting: true }; },
    isProjectionOpen: () => projection,
    openProjection: async () => { calls.push('projection'); projection = true; },
    ...overrides,
  };
  return { deps, calls };
}

test('runs the picture output, the stream and projection in order', async () => {
  const { deps, calls } = fakeDeps();
  const reports: string[] = [];
  const result = await runGoLive(DEFAULT_GO_LIVE_PLAN, deps, (step, state) => reports.push(`${step}:${state}`));
  assert.deepEqual(calls, ['open virtual:studio', 'stream', 'projection']);
  assert.deepEqual(result, { output: { state: 'ok' }, stream: { state: 'ok' }, projection: { state: 'ok' } });
  assert.deepEqual(reports, ['output:running', 'output:ok', 'stream:running', 'stream:ok', 'projection:running', 'projection:ok']);
});

test('a refused stream does not keep projection off; a missing picture skips the stream', async () => {
  const refused = fakeDeps({ startStream: async () => ({ ...IDLE_LIVE_STATUS, error: 'no-key' }) });
  assert.deepEqual(await runGoLive(DEFAULT_GO_LIVE_PLAN, refused.deps, () => {}), {
    output: { state: 'ok' }, stream: { state: 'failed', error: 'no-key' }, projection: { state: 'ok' },
  });

  const noPicture = fakeDeps({ openOutput: async () => { throw new Error('busy'); } });
  assert.deepEqual(await runGoLive(DEFAULT_GO_LIVE_PLAN, noPicture.deps, () => {}), {
    output: { state: 'failed' }, stream: { state: 'failed', error: 'no-picture' }, projection: { state: 'ok' },
  });
  assert.deepEqual(noPicture.calls, ['projection']);
});

test('steps left out of the plan, or already running, are not started again', async () => {
  const { deps, calls } = fakeDeps({ isProjectionOpen: () => true });
  await deps.openOutput('virtual:studio');
  calls.length = 0;
  const result = await runGoLive({ ...DEFAULT_GO_LIVE_PLAN }, deps, () => {});
  assert.deepEqual(calls, ['stream']);
  assert.equal(result.projection?.state, 'ok');

  const only = fakeDeps();
  await runGoLive({ ...DEFAULT_GO_LIVE_PLAN, stream: false }, only.deps, () => {});
  assert.deepEqual(only.calls, ['projection']);
});

test('ending stops projection only when the plan says so', async () => {
  const calls: string[] = [];
  const deps = { stopStream: async () => { calls.push('stop'); }, isProjectionOpen: () => true, closeProjection: async () => { calls.push('close'); } };
  await endGoLive(DEFAULT_GO_LIVE_PLAN, deps);
  assert.deepEqual(calls, ['stop']);
  await endGoLive({ ...DEFAULT_GO_LIVE_PLAN, stopProjectionOnEnd: true }, deps);
  assert.deepEqual(calls, ['stop', 'stop', 'close']);
});
