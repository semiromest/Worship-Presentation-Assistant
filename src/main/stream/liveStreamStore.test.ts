import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LiveStreamStore, type SecretCipher } from './liveStreamStore';

const cipher = (available = true): SecretCipher => ({
  available: () => available,
  encrypt: (t) => Buffer.from(`enc:${Buffer.from(t).toString('hex')}`),
  decrypt: (b) => { const s = b.toString(); if (!s.startsWith('enc:')) throw new Error('bad'); return Buffer.from(s.slice(4), 'hex').toString(); },
});
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'live-store-')), 'live-stream.json');

test('keys are stored encrypted and come back after a restart, never in the settings', async () => {
  const file = tmp();
  const store = new LiveStreamStore(file, cipher());
  const d = await store.saveDestination({ platform: 'youtube', name: 'Church', server: 'rtmps://a.rtmps.youtube.com:443/live2', enabled: true, key: 'abcd-efgh-ijkl-9876' });
  assert.equal(d.hasKey, true);
  assert.equal(d.keyHint, '9876');
  const text = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(text, /abcd-efgh-ijkl-9876/);
  assert.doesNotMatch(text, /hasKey|keyHint/);

  const again = new LiveStreamStore(file, cipher());
  await again.load();
  assert.equal(again.key(d.id), 'abcd-efgh-ijkl-9876');
  assert.deepEqual(again.get().destinations.map((x) => [x.name, x.hasKey, x.keyHint]), [['Church', true, '9876']]);
});

test('editing a destination without a new key keeps the old one', async () => {
  const store = new LiveStreamStore(tmp(), cipher());
  const d = await store.saveDestination({ platform: 'facebook', name: 'FB', server: 'rtmps://live-api-s.facebook.com:443/rtmp/', enabled: true, key: 'FB-KEY-0001' });
  await store.saveDestination({ id: d.id, platform: 'facebook', name: 'Facebook', server: 'rtmps://live-api-s.facebook.com:443/rtmp/', enabled: false });
  assert.equal(store.key(d.id), 'FB-KEY-0001');
  assert.deepEqual(store.get().destinations.map((x) => [x.name, x.enabled, x.hasKey]), [['Facebook', false, true]]);
});

test('rejects bad input: plain RTMP for Facebook, keys with spaces', async () => {
  const store = new LiveStreamStore(tmp(), cipher());
  await assert.rejects(store.saveDestination({ platform: 'facebook', name: '', server: 'rtmp://live-api-s.facebook.com/rtmp/', enabled: true }), /server/);
  await assert.rejects(store.saveDestination({ platform: 'custom', name: '', server: 'rtmp://example.com/live', enabled: true, key: 'has space' }), /key/);
  await assert.rejects(store.saveDestination({ platform: 'custom', name: '', server: 'http://example.com/live', enabled: true }), /server/);
});

test('without OS encryption keys live for the session only', async () => {
  const file = tmp();
  const store = new LiveStreamStore(file, cipher(false));
  const d = await store.saveDestination({ platform: 'custom', name: 'x', server: 'rtmp://example.com/live', enabled: true, key: 'SESSION-KEY' });
  assert.equal(store.key(d.id), 'SESSION-KEY');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /SESSION-KEY/);
  const again = new LiveStreamStore(file, cipher(false));
  await again.load();
  assert.equal(again.key(d.id), null);
  assert.equal(again.get().destinations[0].hasKey, false);
});

test('removing a destination forgets its key; settings are normalized', async () => {
  const file = tmp();
  const store = new LiveStreamStore(file, cipher());
  const d = await store.saveDestination({ platform: 'custom', name: 'x', server: 'rtmp://example.com/live', enabled: true, key: 'K-123456' });
  await store.update({ quality: '720p30', videoKbps: 99999, encoder: 'nope' as never });
  assert.equal(store.get().quality, '720p30');
  assert.equal(store.get().videoKbps, 12000);
  assert.equal(store.get().encoder, 'auto');
  await store.removeDestination(d.id);
  assert.equal(store.key(d.id), null);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /enc:/);
});

test('vertical: Instagram by default, others landscape, and an explicit choice is kept', async () => {
  const store = new LiveStreamStore(tmp(), cipher());
  const ig = await store.saveDestination({ platform: 'instagram', name: '', server: 'rtmps://live-upload.instagram.com:443/rtmp/', enabled: true, key: 'IG-KEY-1' });
  const yt = await store.saveDestination({ platform: 'youtube', name: '', server: 'rtmps://a.rtmps.youtube.com:443/live2', enabled: true, key: 'YT-KEY-1', vertical: true });
  const fb = await store.saveDestination({ platform: 'facebook', name: '', server: 'rtmps://live-api-s.facebook.com:443/rtmp/', enabled: true, key: 'FB-KEY-1' });
  assert.deepEqual([ig.vertical, yt.vertical, fb.vertical], [true, true, false]);
  const edited = await store.saveDestination({ id: yt.id, platform: 'youtube', name: 'Shorts', server: yt.server, enabled: true });
  assert.equal(edited.vertical, true);
});
