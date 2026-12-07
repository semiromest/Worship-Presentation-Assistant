import { test } from 'node:test';
import assert from 'node:assert/strict';
import { androidErrorCode, androidKey, normalizeAndroidDevice, phoneDisplayName, uniqueBySerial } from './androidScreen';
import { withConfig } from '../main/output/androidScreenHub';
import { liveSourceFromLayer, liveSourceKey, normalizeLiveSource } from './liveSource';
import { DEFAULT_STUDIO_SCENE, createStudioLayer, encodedSourceKey, fitRectToAspect, normalizeStudioLayer, rectAspect, studioAndroidNeeds } from './ndiStudio';

test('android devices are validated', () => {
  assert.deepEqual(normalizeAndroidDevice({ serial: 'R58M12ABC', name: ' Galaxy S21 ' }), { serial: 'R58M12ABC', name: 'Galaxy S21' });
  assert.deepEqual(normalizeAndroidDevice({ serial: '0123456789ABCDEF' }), { serial: '0123456789ABCDEF', name: '0123456789ABCDEF' });
  assert.equal(normalizeAndroidDevice({ serial: 'a b' }), undefined);
  assert.equal(normalizeAndroidDevice({ serial: '../x;rm' }), undefined);
  assert.equal(normalizeAndroidDevice(null), undefined);
  assert.equal(androidKey('R58M'), 'adb:R58M');
});

test('open failures are classified for the user', () => {
  const busy = new Error('The device is already in used by another program');
  busy.name = 'DeviceBusyError';
  assert.equal(androidErrorCode(busy), 'busy');
  assert.equal(androidErrorCode(new Error('Access denied (insufficient permissions)')), 'driver');
  assert.equal(androidErrorCode(new Error('LIBUSB_ERROR_NOT_SUPPORTED')), 'driver');
  // Windows: another program (adb server, Android Studio, scrcpy) has the phone open.
  assert.equal(androidErrorCode(new Error('claimInterface error: failed to open device (error 5)')), 'busy');
  assert.equal(androidErrorCode(new Error('socket closed')), 'failed');
});

test('keyframes carry the stream configuration', () => {
  const config = new Uint8Array([0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 2]);
  const slice = new Uint8Array([0, 0, 0, 1, 0x65, 9]);
  assert.deepEqual([...withConfig(config, slice)], [...config, ...slice]);
  assert.equal(withConfig(null, slice), slice);
});

test('android screens as studio layers and live slides', () => {
  const layer = createStudioLayer('screen', { android: { serial: 'R58M', name: 'Galaxy' } });
  assert.equal(layer.fit, 'contain');
  assert.deepEqual(liveSourceFromLayer(layer, ''), { kind: 'android', android: { serial: 'R58M', name: 'Galaxy' } });
  assert.deepEqual(normalizeStudioLayer({ id: 'x', kind: 'screen', android: { serial: 'bad serial' } })?.android, undefined);
  const hidden = createStudioLayer('screen', { android: { serial: 'OTHER', name: 'B' }, visible: false });
  assert.deepEqual(studioAndroidNeeds({ ...DEFAULT_STUDIO_SCENE, layers: [layer, layer, hidden] }), ['R58M']);
  const source = normalizeLiveSource({ kind: 'android', android: { serial: 'R58M', name: 'Galaxy' } })!;
  assert.equal(liveSourceKey(source), 'adb:R58M');
  assert.equal(normalizeLiveSource({ kind: 'android', android: { serial: '' } }), undefined);
});

test('a fitted box takes the picture shape without the bars, then keeps its area when the source turns', () => {
  const box = { x: 0.65, y: 0.65, w: 0.3, h: 0.3 }; // 576×324 px, bottom right
  const portrait = fitRectToAspect(box, 864 / 1920, 'inside');
  assert.ok(Math.abs(portrait.h - 0.3) < 1e-3, 'same height');
  assert.ok(Math.abs(rectAspect(portrait) - 0.45) < 0.01);
  assert.ok(Math.abs(portrait.x + portrait.w / 2 - 0.8) < 1e-3, 'same centre');

  const turned = fitRectToAspect(portrait, 1920 / 864, 'area');
  assert.ok(Math.abs(rectAspect(turned) - 1920 / 864) < 0.01);
  const area = (r: { w: number; h: number }) => r.w * 1920 * r.h * 1080;
  assert.ok(Math.abs(area(turned) / area(portrait) - 1) < 0.01, 'same area');
  assert.ok(turned.x >= 0 && turned.y >= 0 && turned.x + turned.w <= 1 + 1e-9 && turned.y + turned.h <= 1 + 1e-9, 'inside the frame');

  // Larger than the frame: scaled down to fit.
  const tall = fitRectToAspect({ x: 0, y: 0, w: 1, h: 1 }, 0.2, 'area');
  assert.ok(tall.h <= 1 && tall.y >= 0);
  assert.deepEqual(fitRectToAspect(box, 0, 'inside'), box);
});

test('fit box survives normalization and names the encoded source', () => {
  const layer = createStudioLayer('screen', { android: { serial: 'ABC123', name: 'Pixel' }, fitBox: true });
  assert.equal(layer.fitBox, true);
  assert.equal(normalizeStudioLayer({ ...layer, fitBox: 'yes' })?.fitBox, undefined);
  assert.equal(encodedSourceKey(layer), 'adb:ABC123');
  assert.equal(encodedSourceKey(createStudioLayer('presentation')), null);
});

test('a phone is named by its marketing name and listed once', () => {
  // Xiaomi: ro.product.marketname set, the model is a code.
  assert.equal(phoneDisplayName(['Redmi 13', '', '', '', '24040RN64Y']), 'Redmi 13');
  assert.equal(phoneDisplayName(['', ' ', '', '', 'Pixel 8']), 'Pixel 8');
  assert.equal(phoneDisplayName(['', '', '', '', '']), '');
  const a = { serial: 'ee4p', name: 'A' };
  assert.deepEqual(uniqueBySerial([a, { serial: 'ee4p', name: 'B' }, { serial: 'x', name: 'C' }]), [a, { serial: 'x', name: 'C' }]);
});
