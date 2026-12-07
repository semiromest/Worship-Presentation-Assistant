import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cameraVideoConstraints, captureKind, formatLabel, matchCaptureAudio, normalizeCaptureFormat } from './captureDevices';

test('recognises SDI and HDMI capture cards by their driver names', () => {
  assert.equal(captureKind('DeckLink Video Capture'), 'sdi');
  assert.equal(captureKind('Blackmagic WDM Capture'), 'capture');
  assert.equal(captureKind('UltraStudio Recorder 3G'), 'sdi');
  assert.equal(captureKind('USB Capture SDI (2935:0012)'), 'sdi');
  assert.equal(captureKind('USB Capture HDMI 4K+'), 'hdmi');
  assert.equal(captureKind('Cam Link 4K (0fd9:0066)'), 'hdmi');
  assert.equal(captureKind('AVerMedia Live Gamer Portable 2'), 'hdmi');
  assert.equal(captureKind('Integrated Webcam (0c45:6a10)'), null);
  assert.equal(captureKind('HD Pro Webcam C920 (046d:082d)'), null);
  assert.equal(captureKind(''), null);
});

test('pairs a capture card with its audio input', () => {
  const mics = [
    { deviceId: 'default', label: 'Default - Microphone (Realtek)' },
    { deviceId: 'a1', label: 'Microphone (Realtek High Definition Audio)' },
    { deviceId: 'a2', label: 'Digital Audio Interface (2- Cam Link 4K)' },
    { deviceId: 'a3', label: 'DeckLink Audio Capture' },
    { deviceId: 'a4', label: 'Line In (Magewell USB Capture HDMI)' },
  ];
  assert.equal(matchCaptureAudio('Cam Link 4K (0fd9:0066)', mics), 'a2');
  assert.equal(matchCaptureAudio('DeckLink Video Capture', mics), 'a3');
  assert.equal(matchCaptureAudio('USB Capture HDMI (2935:0006)', mics), 'a4');
  assert.equal(matchCaptureAudio('Video Capture', mics), '');
});

test('formats are validated and asked for as ideal constraints', () => {
  assert.deepEqual(normalizeCaptureFormat({ width: 1920, height: 1080, fps: 59.94 }), { width: 1920, height: 1080, fps: 60 });
  assert.equal(normalizeCaptureFormat({ width: 'x' }), undefined);
  assert.equal(normalizeCaptureFormat(null), undefined);
  assert.equal(formatLabel({ width: 1920, height: 1080, fps: 50 }), '1080p50');
  const c = cameraVideoConstraints('dev', { width: 1280, height: 720, fps: 60 });
  assert.deepEqual(c.deviceId, { exact: 'dev' });
  assert.deepEqual(c.frameRate, { ideal: 60 });
  assert.equal(cameraVideoConstraints('').deviceId, undefined);
});
