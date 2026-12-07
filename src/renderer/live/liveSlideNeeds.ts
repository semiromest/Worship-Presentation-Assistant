import type { CaptureFormat } from '../../shared/captureDevices';
import type { LiveSlideWatch } from '../../shared/liveSource';
import type { NdiSourceInfo } from '../../shared/ndiStudio';
import { phoneKey, type PhoneSourceInfo } from '../../shared/phoneLink';

/**
 * What the live-source slides mounted in this window need main to receive. Every renderer adds its
 * source while mounted; the union goes to main (debounced), which receives each source once for all
 * windows and sends it to the ones that asked.
 */
type Need =
  | { kind: 'ndi'; source: NdiSourceInfo }
  | { kind: 'phone'; phone: PhoneSourceInfo }
  | { kind: 'dshow'; name: string; format?: CaptureFormat }
  | { kind: 'android'; serial: string };

const needs = new Map<number, Need>();
let nextId = 1;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastSent = '';

function flush(): void {
  timer = null;
  const watch: LiveSlideWatch = { ndi: [], phones: [], dshow: [], android: [] };
  for (const need of needs.values()) {
    if (need.kind === 'ndi' && !watch.ndi.some((s) => s.name === need.source.name)) watch.ndi.push(need.source);
    if (need.kind === 'phone' && !watch.phones.some((p) => phoneKey(p) === phoneKey(need.phone))) watch.phones.push(need.phone);
    if (need.kind === 'android' && !watch.android.includes(need.serial)) watch.android.push(need.serial);
    if (need.kind === 'dshow' && !watch.dshow.some((d) => d.name === need.name)) watch.dshow.push({ name: need.name, ...(need.format ? { format: need.format } : {}) });
  }
  const json = JSON.stringify(watch);
  if (json === lastSent) return;
  lastSent = json;
  void window.electronAPI?.liveSlideWatch?.(watch).catch(() => { lastSent = ''; });
}

/** Registers a need while a renderer shows it; returns the release function. */
export function addLiveSlideNeed(need: Need): () => void {
  const id = nextId++;
  needs.set(id, need);
  timer ??= setTimeout(flush, 30);
  return () => {
    needs.delete(id);
    timer ??= setTimeout(flush, 30);
  };
}
