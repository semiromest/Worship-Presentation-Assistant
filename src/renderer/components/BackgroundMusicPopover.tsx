import ControlTooltip from './ControlTooltip';
import MotionIcon from './MotionIcon';
import Dialog from './Dialog';
import { playSfx } from '../sfx';
import { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, FolderOpen, Music, Pause, Play, Plus, RefreshCw, Search, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../state/useStore';
import { cn } from '../utils';
import AudioSeekBar from './AudioSeekBar';
import type { YouTubeMusicResult } from '../../shared/youtubeMusic';
import { useBackgroundMusicPlayback } from '../hooks/useBackgroundMusicPlayback';
import { useMusicPreparation } from '../hooks/useMusicPreparation';
import { canAttachSlideMusic } from '../../shared/youtubeMusic';
import { OPEN_SLIDE_MUSIC, PLAY_SLIDE_MUSIC } from '../slideMusicEvents';
import { readRecentMusic, RECENT_MUSIC_EVENT, type RecentMusicEntry } from '../recentMusic';

export default function BackgroundMusicPopover({ onAddSlide, label }: { label?: string; onAddSlide?: (track: YouTubeMusicResult) => void }) {
  useMusicPreparation();
  const { t } = useTranslation();
  const searchRequest = useRef(0);
  // Bir sonuca kısa süre odaklanmak/üzerine gelmek oynatma bağlamını önceden hazırlar; tıklama beklemeden başlar.
  const warmTimer = useRef<ReturnType<typeof setTimeout>>();
  const warmResult = (id: string | null) => {
    clearTimeout(warmTimer.current);
    if (id) warmTimer.current = setTimeout(() => void window.electronAPI?.youtubeMusicPrepare?.(id).catch(() => {}), 300);
  };
  useEffect(() => () => clearTimeout(warmTimer.current), []);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [attachmentTarget, setAttachmentTarget] = useState<string | null>(null);
  const dialogId = useId();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<'local' | 'youtube'>('youtube');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<YouTubeMusicResult[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loadingMore, setLoadingMore] = useState(false);
  const activeQuery = useRef('');
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentMusicEntry[]>(() => readRecentMusic());
  useEffect(() => {
    const refresh = () => setRecent(readRecentMusic());
    window.addEventListener(RECENT_MUSIC_EVENT, refresh);
    return () => window.removeEventListener(RECENT_MUSIC_EVENT, refresh);
  }, []);
  const { audioRef, loading, track, error, setError, liveSlide, current, playing,
    playYouTube, playFile, playPause, playSlide, stop, onPlaying, ended, onError } = useBackgroundMusicPlayback();
  const close = () => { stop(); setOpen(false); playSfx('close'); };
  useEffect(() => {
    const openAttachment = (event: Event) => {
      const id = (event as CustomEvent<{ slideId?: string }>).detail?.slideId;
      const slide = useStore.getState().presentation.slides.find(item => item.id === id);
      if (!slide || !canAttachSlideMusic(slide)) return;
      returnFocus.current = event.target instanceof HTMLElement ? event.target : triggerRef.current;
      setAttachmentTarget(slide.id); setSource('youtube'); setOpen(true); playSfx('open');
    };
    const playAttachment = (event: Event) => {
      const id = (event as CustomEvent<{ slideId?: string }>).detail?.slideId;
      if (typeof id === 'string') playSlide(id);
    };
    window.addEventListener(OPEN_SLIDE_MUSIC, openAttachment);
    window.addEventListener(PLAY_SLIDE_MUSIC, playAttachment);
    return () => { window.removeEventListener(OPEN_SLIDE_MUSIC, openAttachment); window.removeEventListener(PLAY_SLIDE_MUSIC, playAttachment); };
  }, [playSlide]);
  const attach = (video: YouTubeMusicResult) => {
    const state = useStore.getState();
    const slide = state.presentation.slides.find(item => item.id === attachmentTarget);
    if (!slide || !canAttachSlideMusic(slide)) { returnFocus.current = triggerRef.current; close(); return; }
    const host = returnFocus.current?.closest<HTMLElement>('[data-testid="slide-music-attachment"]');
    if (host) returnFocus.current = host;
    state.dispatchUndo({ type: 'SET', payload: { ...state.presentation, slides: state.presentation.slides.map(item => item.id === slide.id
      ? { ...item, youtubeMusic: { ...video }, musicSettings: { ...item.musicSettings, attachment: !item.youtubeMusic || item.musicSettings?.attachment === true, autoPlay: false } } : item) } });
    close();
  };
  const folder = useStore(s => s.backgroundMusicFolder);
  const files = useStore(s => s.backgroundMusicFiles);
  const setFolder = useStore(s => s.setBackgroundMusicFolder);
  const setFiles = useStore(s => s.setBackgroundMusicFiles);
  const scan = async (path = folder) => {
    if (!path) return;
    try {
      const result = await window.electronAPI?.readAudioFolder?.(path, true);
      if (result?.missing) { setError(t('settings.backgroundMusicMissing')); playSfx('error'); }
      else { setError(null); setFiles(result?.paths ?? []); if (result) playSfx('complete'); }
    } catch { setError(t('settings.backgroundMusicMissing')); playSfx('error'); }
  };
  const chooseFolder = async () => {
    const path = await window.electronAPI?.selectAudioFolder?.();
    if (!path) return;
    setFolder(path); await scan(path);
  };
  useEffect(() => {
    const requests = searchRequest;
    const initialFolder = useStore.getState().backgroundMusicFolder;
    if (initialFolder) void window.electronAPI?.readAudioFolder(initialFolder, true).then(result => {
      if (result && !result.missing) useStore.getState().setBackgroundMusicFiles(result.paths);
    });
    return () => { requests.current++; };
  }, []);
  useEffect(() => { if (liveSlide) setSource('youtube'); }, [liveSlide]);

  const changeQuery = (value: string) => {
    searchRequest.current++;
    setQuery(value); setResults([]); setNextCursor(undefined); setSearched(false);
    setSearching(false); setLoadingMore(false); setError(null); setAdded(null);
    activeQuery.current = '';
  };
  const search = async (more = false) => {
    const text = more ? activeQuery.current : query.trim();
    if (!text || (more && (!nextCursor || loadingMore))) return;
    const request = ++searchRequest.current;
    if (more) setLoadingMore(true);
    else {
      activeQuery.current = text;
      setResults([]); setNextCursor(undefined); setSearching(true); setAdded(null);
    }
    setError(null);
    try {
      const response = await window.electronAPI.youtubeMusicSearch(text, more ? nextCursor : undefined);
      if (request !== searchRequest.current) return;
      setSearched(true);
      if (response.ok) {
        setResults(previous => {
          const entries = new Map((more ? previous : []).map(result => [result.id, result]));
          for (const result of response.results) if (!entries.has(result.id)) entries.set(result.id, result);
          return [...entries.values()];
        });
        setNextCursor(response.nextCursor);
      } else {
        if (response.error === 'search-expired') setNextCursor(undefined);
        setError(t(response.error === 'search-expired' ? 'settings.youtubeSearchExpired' : response.error === 'invalid-link' ? 'settings.youtubeInvalidLink' : response.error === 'video-unavailable' ? 'settings.youtubeVideoUnavailable' : 'settings.youtubeSearchError'));
      }
    } catch { if (request === searchRequest.current) setError(t('settings.youtubeSearchError')); }
    finally { if (request === searchRequest.current) { setSearching(false); setLoadingMore(false); } }
  };

  return (
    <div className="relative shrink-0">
      <audio ref={audioRef} data-testid="background-music-audio" onEnded={ended} onPlaying={onPlaying} onError={onError} />
      <ControlTooltip descriptionKey={'settings.backgroundMusic'}><button type="button" ref={triggerRef} data-testid="background-music-toggle" onClick={() => { returnFocus.current = triggerRef.current; setAttachmentTarget(null); setSource('youtube'); setOpen(true); playSfx('open'); }} aria-haspopup="dialog" aria-controls={open ? dialogId : undefined} title={t('settings.backgroundMusic')} aria-label={t('settings.backgroundMusic')} aria-expanded={open} className={cn('p-2.5 rounded-md border transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none', playing ? 'bg-blue-600/20 border-blue-500/40 text-blue-300' : 'bg-white/5 hover:bg-white/10 border-white/10 text-white/60 hover:text-white')}>
        <MotionIcon name="audio-lines" active={playing} loop />{error && <AlertCircle data-testid="music-error-indicator" className="w-3.5 h-3.5 text-red-400" aria-label={error} />}{label && <span className="design-action-label">{label}</span>}
      </button></ControlTooltip>
      <Dialog open={open} onClose={close} labelledBy={dialogId + '-title'} returnFocus={returnFocus}
        className="design-music-dialog rounded-xl border border-white/10 bg-[#1a1a1a] shadow-2xl">
        <div id={dialogId} data-testid="background-music-menu" className="design-music-shell">
          <header className="design-music-header">
          <div className="flex items-center justify-between mb-3"><h2 id={dialogId + '-title'} className="text-base font-semibold">{t(attachmentTarget ? 'slideAudio.dialogTitle' : 'settings.backgroundMusic')}</h2><ControlTooltip descriptionKey={'common.close'}><button type="button" data-testid="music-dialog-close" onClick={close} aria-label={t('common.close')} className="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-white/10"><X className="w-4 h-4" /></button></ControlTooltip></div>
          <div className="flex gap-1 mb-3 rounded-lg bg-black/25 p-1">
            {(attachmentTarget ? ['youtube'] as const : ['youtube', 'local'] as const).map(value => <button type="button" key={value} data-testid={`music-source-${value}`} aria-pressed={source === value} onClick={() => { if (source !== value) { setSource(value); playSfx('swipe'); } }} className={cn('flex-1 rounded-md py-1.5 text-xs', source === value ? 'bg-white/10 text-white' : 'text-white/50 hover:text-white')}>{value === 'youtube' ? 'YouTube' : t('settings.backgroundMusicLocal')}</button>)}
          </div>
          </header>
          <section className="design-music-body">
          {!attachmentTarget && recent.length > 0 && <div data-testid="recent-music" className="mb-3">
            <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-white/45">{t('settings.recentMusic')}</h3>
            <div className="space-y-1">{recent.map(entry => {
              const key = entry.kind === 'youtube' ? entry.id : entry.path;
              const active = entry.kind === 'youtube' ? track?.id === entry.id : current === entry.path;
              return <button key={key} type="button" data-testid="recent-music-item" disabled={!!liveSlide}
                onClick={() => { if (entry.kind === 'youtube') void playYouTube({ id: entry.id, title: entry.title, duration: entry.duration }); else playFile(entry.path); }}
                className={cn('w-full flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs disabled:opacity-40', active ? 'bg-blue-600/20 text-blue-200' : 'bg-white/5 text-white/70 hover:bg-white/10')}>
                {entry.kind === 'youtube' ? <Play className="w-3.5 h-3.5 shrink-0" /> : <Music className="w-3.5 h-3.5 shrink-0" />}
                <span className="min-w-0 flex-1 truncate">{entry.kind === 'youtube' ? entry.title : entry.path.split(/[\\/]/).pop()}</span>
                {entry.kind === 'youtube' && entry.duration > 0 && <span className="shrink-0 text-[11px] text-white/55">{Math.floor(entry.duration / 60)}:{String(entry.duration % 60).padStart(2, '0')}</span>}
              </button>;
            })}</div>
          </div>}
          {source === 'local' ? <>
            <div className="flex gap-2"><button type="button" onClick={chooseFolder} className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 px-2 py-2 text-xs font-semibold"><FolderOpen className="w-3.5 h-3.5" />{t('settings.backgroundMusicChooseFolder')}</button>{folder && <ControlTooltip descriptionKey={'settings.backgroundMusicRefresh'}><button type="button" onClick={() => void scan()} title={t('settings.backgroundMusicRefresh')} className="rounded-lg border border-white/10 px-2 text-white/60 hover:bg-white/10"><RefreshCw className="w-3.5 h-3.5" /></button></ControlTooltip>}</div>
            {folder && <ControlTooltip><div className="mt-2 text-[11px] text-white/55 truncate" title={folder}>{folder}</div></ControlTooltip>}
            <div className="design-music-results mt-2 space-y-1">{files.length ? files.map(file => <button key={file} type="button" disabled={!!liveSlide} onClick={() => playFile(file)} className={cn('w-full flex items-center gap-2 rounded-lg px-2 py-2 text-left text-xs disabled:opacity-40', current === file ? 'bg-blue-600/20 text-blue-200' : 'bg-white/5 text-white/70 hover:bg-white/10')}><Music className="w-3.5 h-3.5 shrink-0" /><span className="truncate">{file.split(/[\\/]/).pop()}</span>{current === file && playing && <span className="ml-auto text-[11px]">▶</span>}</button>) : <div className="py-4 text-center text-[11px] text-white/55">{folder ? t('settings.backgroundMusicEmpty') : t('settings.backgroundMusicChooseHint')}</div>}</div>
          </> : <>
            <form onSubmit={event => { event.preventDefault(); void search(); }} className="flex gap-2">
              <input data-testid="youtube-music-query" aria-label={t('settings.youtubeSearch')} value={query} onChange={event => changeQuery(event.target.value)} maxLength={2048} placeholder={t('settings.youtubeSearchPlaceholder')} className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/25 px-2 py-2 text-xs focus:outline-none focus:border-blue-500" />
              <ControlTooltip descriptionKey={'settings.youtubeSearch'}><button type="submit" disabled={searching || !query.trim()} aria-label={t('settings.youtubeSearch')} className="rounded-lg bg-blue-600 px-3 hover:bg-blue-500 disabled:opacity-40">{searching ? <MotionIcon name="loader" active loop /> : <Search className="w-4 h-4" />}</button></ControlTooltip>
            </form>
            <div className="design-music-results mt-3 space-y-2" data-testid="youtube-music-results">
              {results.map(video => <div key={video.id} className={cn('design-music-result rounded-lg border border-white/10', track?.id === video.id ? 'bg-blue-600/20' : 'bg-white/5')}>
                <button type="button" disabled={!!liveSlide} data-testid={`youtube-result-${video.id}`} onClick={() => { warmResult(null); void playYouTube(video); }} onPointerEnter={() => warmResult(video.id)} onPointerLeave={() => warmResult(null)} onFocus={() => warmResult(video.id)} onBlur={() => warmResult(null)} className="w-full flex items-center gap-2 px-2 py-2 text-left text-xs text-white/80 hover:bg-white/10 disabled:opacity-40">
                  <Play className="w-3.5 h-3.5 shrink-0" /><span className="min-w-0 flex-1 line-clamp-2">{video.title}</span>{video.duration > 0 && <span className="shrink-0 text-[11px] text-white/55">{Math.floor(video.duration / 60)}:{String(video.duration % 60).padStart(2, '0')}</span>}
                </button>
                {(onAddSlide || attachmentTarget) && <button type="button" data-testid={`youtube-add-slide-${video.id}`} onClick={() => { if (attachmentTarget) attach(video); else { onAddSlide?.(video); setAdded(video.title); } }} className="design-music-add flex items-center justify-center gap-1.5 rounded-lg bg-blue-600/15 px-3 py-2 text-xs font-medium text-blue-200 hover:bg-blue-600/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400"><Plus className="h-3.5 w-3.5" />{t(attachmentTarget ? 'slideAudio.attach' : 'settings.youtubeAddMusicSlide')}</button>}
              </div>)}
              {searched && !searching && !results.length && !error && <p className="py-4 text-center text-xs text-white/55">{t('settings.youtubeNoResults')}</p>}
            {nextCursor && <button type="button" data-testid="youtube-load-more" disabled={loadingMore || searching}
              onClick={() => void search(true)} className="mt-2 w-full rounded-lg border border-white/15 px-3 py-2 text-xs hover:bg-white/10 disabled:opacity-40">
              {loadingMore ? t('settings.youtubeSearchingMore') : t('settings.youtubeLoadMore')}
            </button>}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-white/50">{t(attachmentTarget ? 'slideAudio.attachHint' : 'settings.youtubeMusicSlideHint')}</p>
            {added && <p role="status" className="mt-2 text-xs text-emerald-300">{t('settings.youtubeMusicSlideAdded', { title: added })}</p>}
          </>}
          </section>
          <footer className="design-music-footer">
          {(track || loading) && <div className="mt-2 flex gap-2 items-center text-[11px] text-white/60" data-testid="youtube-music-status">{loading && <MotionIcon name="loader" active loop />}<span className="truncate">{loading ? t('settings.youtubeLoading') : track?.title}</span></div>}
          <div className="mt-3"><AudioSeekBar audioRef={audioRef} trackKey={current} /></div>
          <div className="mt-2 pt-2 border-t border-white/10 flex gap-2">
            <button type="button" data-testid="background-music-play-pause" onClick={playPause} disabled={(!current && !liveSlide) || loading} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1.5 text-xs disabled:opacity-30"><span key={playing ? 'pause' : 'play'} className="ui-control-icon">{playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}</span>{playing ? t('common.pause') : t('common.play')}</button>
            <button type="button" data-testid="background-music-stop" onClick={() => { stop(); playSfx('stop'); }} disabled={!current && !loading} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1.5 text-xs disabled:opacity-30"><Square className="w-3.5 h-3.5" />{t('common.stop')}</button>
          </div>
          {liveSlide && <p data-testid="music-slide-live-status" role="status" className="mt-2 rounded-lg border border-blue-500/30 bg-blue-500/10 p-2 text-[11px] leading-relaxed text-blue-200">{t('settings.youtubeMusicSlideLive')}</p>}
          {error && <div role="alert" className="mt-2 text-[11px] text-red-400">{error}</div>}
          </footer>
        </div>
      </Dialog>
    </div>
  );
}
