import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STUDIO_SCENE, LOWER_BAND, MAX_STUDIO_LAYERS, NDI_SCENARIOS, captionsRegion, createStudioLayer, fitRect, normalizeStudioLayer, normalizeStudioScene, pagePlacement, regionClip, studioImageName, studioVideoSrc, studioImageSrc, studioNdiNeeds,
} from './ndiStudio';
import { KEYED_OUTPUT_IDS, NDI_STUDIO_OUTPUT_ID, SILENT_OUTPUT_IDS, VIRTUAL_OUTPUT_IDS } from './virtualOutputs';

test('malformed scenes fall back to safe defaults', () => {
  assert.deepEqual(normalizeStudioScene(null), DEFAULT_STUDIO_SCENE);
  assert.deepEqual(normalizeStudioScene('nope'), DEFAULT_STUDIO_SCENE);
  const scene = normalizeStudioScene({
    background: { kind: 'color', color: 'red' },
    layers: [{ kind: 'bogus' }, { kind: 'camera', id: 'cam<1>', opacity: 9, rect: { x: -5, y: 0.5, w: 3, h: 0 }, crop: { left: 0.9 }, chroma: { similarity: -1 } }],
    audio: { micGain: 99, ndiSource: 42 },
  });
  assert.deepEqual(scene.background, { kind: 'color', color: '#000000' }, 'only #rrggbb colours pass');
  assert.equal(scene.layers.length, 1, 'unknown layer kinds are dropped');
  const [layer] = scene.layers;
  assert.equal(layer.id, 'cam1', 'ids are reduced to safe characters');
  assert.equal(layer.opacity, 1);
  assert.equal(layer.rect.w, 1);
  assert.equal(layer.rect.h, 0.02, 'a box never collapses');
  assert.ok(layer.rect.x > -1, 'a box never leaves the frame completely');
  assert.equal(layer.crop.left, 0.45);
  assert.equal(layer.chroma.similarity, 0);
  assert.equal(scene.audio.micGain, 4);
  assert.equal(scene.audio.ndiSource, '');
});

test('layer count is capped and duplicate ids are made unique', () => {
  const layers = Array.from({ length: MAX_STUDIO_LAYERS + 5 }, () => ({ kind: 'color', id: 'same' }));
  const scene = normalizeStudioScene({ layers });
  assert.equal(scene.layers.length, MAX_STUDIO_LAYERS);
  assert.equal(new Set(scene.layers.map((l) => l.id)).size, MAX_STUDIO_LAYERS);
});

test('the studio receives only visible NDI layers, plus the source chosen for audio', () => {
  const scene = normalizeStudioScene({
    layers: [
      createStudioLayer('ndi', { source: { name: 'CAM (PTZ)', urlAddress: '10.0.0.5:5961' } }),
      createStudioLayer('ndi', { source: { name: 'PHONE (Cam)' }, visible: false }),
      createStudioLayer('ndi', { source: { name: 'CAM (PTZ)' } }),
      createStudioLayer('lyrics'),
    ],
    audio: { ndiSource: 'MIXER (Audio)' },
  });
  const needs = studioNdiNeeds(scene);
  assert.deepEqual(needs.video, ['CAM (PTZ)']);
  assert.equal(needs.audio, 'MIXER (Audio)');
  assert.equal(needs.sources.get('CAM (PTZ)')?.urlAddress, '10.0.0.5:5961', 'the address from the finder is kept');
  assert.ok(needs.sources.has('PHONE (Cam)'));
});

test('fitRect places a 16:9 source like CSS object-fit', () => {
  assert.deepEqual(fitRect('contain', 100, 100, 1920, 1080), { x: 0, y: 21.875, w: 100, h: 56.25 });
  assert.deepEqual(fitRect('cover', 100, 100, 1920, 1080), { x: -38.888888888888886, y: 0, w: 177.77777777777777, h: 100 });
  assert.deepEqual(fitRect('stretch', 100, 50, 1920, 1080), { x: 0, y: 0, w: 100, h: 50 });
});

test('every studio scenario builds a valid scene and turns on the studio output', () => {
  for (const scenario of NDI_SCENARIOS) {
    for (const output of scenario.outputs) assert.ok(VIRTUAL_OUTPUT_IDS.includes(output), `${scenario.id}: ${output}`);
    if (!scenario.scene) continue;
    assert.deepEqual(scenario.outputs, [NDI_STUDIO_OUTPUT_ID]);
    const scene = scenario.scene({ cameraId: 'cam', micId: 'mic', ndi: { name: 'X (Y)' } });
    assert.deepEqual(normalizeStudioScene(scene), scene, `${scenario.id} is already normalized`);
    assert.ok(scene.layers.length > 0);
  }
});

test('key layers are transparent and lyrics/captions never carry sound', () => {
  for (const id of SILENT_OUTPUT_IDS) assert.ok(KEYED_OUTPUT_IDS.includes(id));
  assert.ok(KEYED_OUTPUT_IDS.includes(NDI_STUDIO_OUTPUT_ID));
  assert.ok(!SILENT_OUTPUT_IDS.includes(NDI_STUDIO_OUTPUT_ID), 'the studio has its own audio mix');
});

test('image layers only point at image files through the media protocol', () => {
  const src = studioImageSrc('C:\\Logos\\church logo.png');
  assert.equal(src, 'local-resource://mediafile/' + encodeURIComponent('C:/Logos/church logo.png'));
  assert.equal(studioImageName(src), 'church logo.png');
  assert.equal(studioImageSrc('C:/secret/.env'), '', 'non-images get no src');
  const layer = createStudioLayer('image', { src });
  assert.equal(layer.src, src);
  assert.equal(layer.fit, 'contain');
  for (const bad of ['file:///C:/a.png', 'local-resource://mediafile/' + encodeURIComponent('C:/a.exe'), 'local-resource://mediafile/%ZZ.png', 42]) {
    const scene = normalizeStudioScene({ layers: [{ kind: 'image', id: 'i', src: bad }] });
    assert.equal(scene.layers[0].src, '', String(bad));
  }
});

test('lyrics and captions boxes hug their lower band, and old full-frame lyrics keep the same picture', () => {
  const lyrics = createStudioLayer('lyrics');
  assert.deepEqual(lyrics.rect, LOWER_BAND);
  assert.deepEqual(lyrics.region, LOWER_BAND);
  // The band of the page lands exactly where it was on the full-frame page.
  const p = pagePlacement(lyrics);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(lyrics.rect.y + p.y * lyrics.rect.h, 0);
  near(p.h * lyrics.rect.h, 1);
  near(p.w * lyrics.rect.w, 1);
  const old = normalizeStudioLayer({ id: 'l', kind: 'lyrics', rect: { x: 0, y: 0, w: 1, h: 1 } })!;
  assert.deepEqual(old.rect, LOWER_BAND);
  assert.deepEqual(old.region, LOWER_BAND);
  const moved = normalizeStudioLayer({ ...lyrics, rect: { x: 0.1, y: 0.1, w: 0.5, h: 0.2 } })!;
  assert.deepEqual(moved.region, LOWER_BAND, 'a placed box keeps its region');
  assert.equal(normalizeStudioLayer({ id: 'c', kind: 'camera', region: LOWER_BAND })!.region, undefined, 'only page layers have a region');
  assert.deepEqual(captionsRegion(LOWER_BAND, true), { ...LOWER_BAND, y: 0 });
  assert.equal(regionClip(undefined), undefined);
  assert.equal(regionClip(LOWER_BAND), 'inset(58.000% 0.000% 0.000% 0.000%)');
});

test('text, video, lock and take survive normalising, and nothing unsafe gets through', () => {
  const text = normalizeStudioLayer({ id: 't', kind: 'text', text: { title: 'Pastor John', subtitle: 'Sermon', style: 'box', align: 'center', accent: '#FF0000' } })!;
  assert.deepEqual(text.text, { title: 'Pastor John', subtitle: 'Sermon', style: 'box', align: 'center', accent: '#ff0000' });
  const bad = normalizeStudioLayer({ id: 't', kind: 'text', text: { title: 5, style: 'neon', align: 'up', accent: 'red' } })!;
  assert.deepEqual(bad.text, { title: '', subtitle: '', style: 'band', align: 'left', accent: '#3b82f6' });
  assert.ok(createStudioLayer('text').rect.h < 0.3, 'a new title is a lower-third box');
  const video = studioVideoSrc('C:/Media/loop.mp4');
  assert.equal(normalizeStudioLayer({ id: 'v', kind: 'video', src: video })!.src, video);
  assert.equal(normalizeStudioLayer({ id: 'v', kind: 'video', src: studioImageSrc('C:/a.png') })!.src, '', 'an image is not a video');
  assert.equal(studioVideoSrc('C:/a.exe'), '');
  assert.equal(normalizeStudioLayer({ id: 'c', kind: 'color', locked: true })!.locked, true);
  assert.equal(normalizeStudioLayer({ id: 'c', kind: 'color', locked: 'yes' })!.locked, undefined);
  assert.deepEqual(normalizeStudioScene({ take: { id: 5, fadeMs: 99999 } }).take, { id: 5, fadeMs: 3000 });
  assert.equal(normalizeStudioScene({ take: { id: 'x' } }).take, undefined);
});
