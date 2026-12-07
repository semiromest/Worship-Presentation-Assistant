/** Live stream settings, status and ffmpeg info for the stream panels and the Go Live button. */
import { useCallback, useEffect, useState } from 'react';
import { IDLE_LIVE_STATUS, type LiveFfmpegInfo, type LiveStreamSettings, type LiveStreamStatus } from '../../shared/liveStream';

const api = () => window.electronAPI;

/** Settings, status and ffmpeg info, kept current. Null where the desktop API is missing (web build). */
export function useLiveStream() {
  const supported = typeof api()?.liveGetSettings === 'function';
  const [settings, setSettings] = useState<LiveStreamSettings | null>(null);
  const [persistsKeys, setPersistsKeys] = useState(true);
  const [status, setStatus] = useState<LiveStreamStatus>(IDLE_LIVE_STATUS);
  const [info, setInfo] = useState<LiveFfmpegInfo | null>(null);
  /** The settings could not be read: shown with a retry instead of an endless "Starting…". */
  const [loadFailed, setLoadFailed] = useState(false);

  const reload = useCallback(async () => {
    setLoadFailed(false);
    const value = await api()?.liveGetSettings?.().catch(() => null);
    if (value) { setSettings(value.settings); setPersistsKeys(value.persistsKeys); }
    else setLoadFailed(true);
  }, []);
  const probe = useCallback(async (refresh = false) => {
    const value = await api()?.liveFfmpegInfo?.(refresh);
    if (value) setInfo(value);
  }, []);

  useEffect(() => {
    if (!supported) return;
    let alive = true;
    void reload();
    void api()?.liveGetStatus?.().then((s) => { if (alive && s) setStatus(s); });
    const off = api()?.onLiveStatus?.((s) => setStatus(s));
    return () => { alive = false; off?.(); };
  }, [supported, reload]);

  return { supported, settings, setSettings, persistsKeys, status, info, setInfo, reload, probe, loadFailed };
}

export type LiveStreamApi = ReturnType<typeof useLiveStream>;
