import type { YouTubeMusicResult } from '../shared/youtubeMusic';

export type RecentMusicEntry =
  | { kind: 'youtube'; id: string; title: string; duration: number }
  | { kind: 'file'; path: string };

export const RECENT_MUSIC_KEY = 'recent-music-v1';
export const RECENT_MUSIC_LIMIT = 3;
export const RECENT_MUSIC_EVENT = 'recent-music-changed';

const entryKey = (entry: RecentMusicEntry) => entry.kind === 'youtube' ? `yt:${entry.id}` : `file:${entry.path}`;

function isEntry(value: unknown): value is RecentMusicEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  if (entry.kind === 'youtube') return typeof entry.id === 'string' && typeof entry.title === 'string' && typeof entry.duration === 'number';
  return entry.kind === 'file' && typeof entry.path === 'string';
}

export function readRecentMusic(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): RecentMusicEntry[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(RECENT_MUSIC_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isEntry).slice(0, RECENT_MUSIC_LIMIT) : [];
  } catch { return []; }
}

/** Puts the entry first, drops its older copy and keeps only the newest few. */
export function pushRecentMusic(list: RecentMusicEntry[], entry: RecentMusicEntry): RecentMusicEntry[] {
  const key = entryKey(entry);
  return [entry, ...list.filter(item => entryKey(item) !== key)].slice(0, RECENT_MUSIC_LIMIT);
}

export function rememberMusic(entry: RecentMusicEntry, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(RECENT_MUSIC_KEY, JSON.stringify(pushRecentMusic(readRecentMusic(storage), entry)));
    globalThis.dispatchEvent?.(new Event(RECENT_MUSIC_EVENT));
  } catch { /* storage full or unavailable: the list is only a convenience */ }
}

export const rememberYouTube = (video: YouTubeMusicResult) =>
  rememberMusic({ kind: 'youtube', id: video.id, title: video.title, duration: video.duration });
export const rememberFile = (path: string) => rememberMusic({ kind: 'file', path });
