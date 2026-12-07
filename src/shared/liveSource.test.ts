import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSourceFromLayer, liveSourceKey, liveSourceName, normalizeLiveSlideWatch, normalizeLiveSource } from './liveSource';
import { createStudioLayer, normalizeStudioLayer, studioDshowNeeds, DEFAULT_STUDIO_SCENE } from './ndiStudio';

test('live sources are validated; anything malformed is dropped', () => {
  assert.deepEqual(normalizeLiveSource({ kind: 'ndi', source: { name: 'PC (Cam 1)' } }), { kind: 'ndi', source: { name: 'PC (Cam 1)' } });
  assert.deepEqual(normalizeLiveSource({ kind: 'camera', deviceId: '', dshow: 'Blackmagic WDM Capture', label: 'Deck', format: { width: 1920, height: 1080, fps: 50 } }),
    { kind: 'camera', deviceId: '', dshow: 'Blackmagic WDM Capture', label: 'Deck', format: { width: 1920, height: 1080, fps: 50 } });
  assert.equal(normalizeLiveSource({ kind: 'camera', deviceId: '' }), undefined);
  assert.equal(normalizeLiveSource({ kind: 'window', window: { id: 'window:1:0', name: '' } }), undefined);
  assert.deepEqual(normalizeLiveSource({ kind: 'window', window: { id: 'javascript:x', name: 'Projecting to this PC' } }), { kind: 'window', window: { id: '', name: 'Projecting to this PC' } });
  assert.equal(normalizeLiveSource({ kind: 'other' }), undefined);
  assert.equal(normalizeLiveSource(null), undefined);
});

test('names and keys', () => {
  assert.equal(liveSourceName({ kind: 'ndi', source: { name: 'CHURCH-PC (Main Cam)' } }), 'Main Cam');
  assert.equal(liveSourceName({ kind: 'android', android: { serial: 'R58M', name: 'Redmi 13' } }), 'Redmi 13 · USB');
  assert.equal(liveSourceKey({ kind: 'camera', deviceId: 'abc', label: '' }), 'camera:abc');
  assert.equal(liveSourceKey({ kind: 'phone', phone: { name: 'P', host: '10.0.0.2', port: 5970 } }), 'phone:10.0.0.2:5970');
});

test('studio layers become live slides', () => {
  const camera = createStudioLayer('camera', { deviceId: 'dev1', format: { width: 1280, height: 720, fps: 60 } });
  assert.deepEqual(liveSourceFromLayer(camera, 'Cam'), { kind: 'camera', deviceId: 'dev1', label: 'Cam', format: { width: 1280, height: 720, fps: 60 } });
  assert.equal(liveSourceFromLayer(createStudioLayer('lyrics'), 'x'), null);
  const screen = createStudioLayer('screen', { window: { id: 'window:42:0', name: 'Connect' } });
  assert.equal(screen.fit, 'contain');
  assert.deepEqual(liveSourceFromLayer(screen, ''), { kind: 'window', window: { id: 'window:42:0', name: 'Connect' } });
});

test('ffmpeg camera layers are listed for the studio window', () => {
  const deck = normalizeStudioLayer({ id: 'd', kind: 'camera', dshow: 'Decklink Video Capture', format: { width: 1920, height: 1080, fps: 50 } })!;
  const hidden = normalizeStudioLayer({ id: 'h', kind: 'camera', dshow: 'Other', visible: false })!;
  assert.deepEqual(studioDshowNeeds({ ...DEFAULT_STUDIO_SCENE, layers: [deck, hidden] }), [{ name: 'Decklink Video Capture', format: { width: 1920, height: 1080, fps: 50 } }]);
});

test('slide watch requests are capped and cleaned', () => {
  const watch = normalizeLiveSlideWatch({ ndi: [{ name: 'A' }, { bad: 1 }], phones: [{ host: 'x y' }], dshow: [{ name: 'Deck' }, { name: '' }], android: ['R58M', 'a b', 7] });
  assert.deepEqual(watch, { ndi: [{ name: 'A' }], phones: [], dshow: [{ name: 'Deck' }], android: ['R58M'] });
  assert.deepEqual(normalizeLiveSlideWatch(undefined), { ndi: [], phones: [], dshow: [], android: [] });
});
