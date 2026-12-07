import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pushRecentMusic, readRecentMusic, rememberMusic, RECENT_MUSIC_KEY } from './recentMusic';

const memory = () => { const data = new Map<string, string>(); return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } }; };

test('keeps the three newest tracks, newest first, without duplicates', () => {
  let list = pushRecentMusic([], { kind: 'youtube', id: 'a', title: 'A', duration: 1 });
  list = pushRecentMusic(list, { kind: 'file', path: 'C:/m/b.mp3' });
  list = pushRecentMusic(list, { kind: 'youtube', id: 'c', title: 'C', duration: 3 });
  list = pushRecentMusic(list, { kind: 'youtube', id: 'a', title: 'A', duration: 1 });
  assert.deepEqual(list.map(e => e.kind === 'youtube' ? e.id : e.path), ['a', 'c', 'C:/m/b.mp3']);
  list = pushRecentMusic(list, { kind: 'youtube', id: 'd', title: 'D', duration: 4 });
  assert.equal(list.length, 3);
  assert.equal(list[0].kind === 'youtube' && list[0].id, 'd');
});

test('stores the list and ignores corrupt data', () => {
  const storage = memory();
  rememberMusic({ kind: 'file', path: 'x.mp3' }, storage);
  assert.deepEqual(readRecentMusic(storage), [{ kind: 'file', path: 'x.mp3' }]);
  storage.setItem(RECENT_MUSIC_KEY, '{broken');
  assert.deepEqual(readRecentMusic(storage), []);
  storage.setItem(RECENT_MUSIC_KEY, JSON.stringify([{ kind: 'youtube', id: 1 }, { kind: 'file', path: 'ok.mp3' }]));
  assert.deepEqual(readRecentMusic(storage), [{ kind: 'file', path: 'ok.mp3' }]);
});
