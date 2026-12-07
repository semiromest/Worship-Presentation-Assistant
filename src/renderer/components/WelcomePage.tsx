import { useEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, FilePlus2, FileText, FolderOpen, History, Loader2, Search } from 'lucide-react';
import { useStore } from '../state/useStore';
import { isLiveSavePreset } from '../hooks/useLiveSave';
import { playSfx } from '../sfx';
import type { Preset } from '../../shared/presentation';
import { latestPreset, WELCOME_ON_START_KEY } from '../welcomeStartup';
import { cn } from '../utils';

type Props = {
  /** Creates the presentation, named as typed (blank: the default name). */
  onNew: (name?: string) => void | Promise<unknown>;
  /** Opens a .gpres file chosen in the file dialog. */
  onOpen: () => void | Promise<unknown>;
  /** Opens a presentation from the app's library (or its newest autosave, for "continue"). */
  onContinue: (preset: Preset) => void | Promise<unknown>;
  onClose: () => void;
};

type ActionId = 'new' | 'open' | 'continue';

/** Each action has its own colour so it is recognised at a glance, not only by its label. */
const TONES = {
  new: { tile: 'bg-blue-500/15 text-blue-300 ring-blue-400/30', hover: 'hover:border-blue-400/50 focus-visible:border-blue-400/60', glow: 'from-blue-500/[0.10]' },
  open: { tile: 'bg-amber-500/15 text-amber-300 ring-amber-400/30', hover: 'hover:border-amber-400/50 focus-visible:border-amber-400/60', glow: 'from-amber-500/[0.10]' },
  continue: { tile: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/30', hover: 'hover:border-emerald-400/50 focus-visible:border-emerald-400/60', glow: 'from-emerald-500/[0.10]' },
} as const;

/** "3 hours ago", in the interface language. */
function timeAgo(timestamp: number, language: string): string {
  const seconds = Math.round((timestamp - Date.now()) / 1000);
  const steps: Array<[Intl.RelativeTimeFormatUnit, number]> = [['year', 31_536_000], ['month', 2_592_000], ['week', 604_800], ['day', 86_400], ['hour', 3_600], ['minute', 60]];
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  for (const [unit, size] of steps) if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  return format.format(0, 'minute');
}

export default function WelcomePage({ onNew, onOpen, onContinue, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const presets = useStore(s => s.presets);
  const presentationId = useStore(s => s.presentation.id);
  const initialId = useRef(presentationId);
  const [busy, setBusy] = useState<ActionId | null>(null);
  const [showOnStart, setShowOnStart] = useState(true);
  const last = useMemo(() => latestPreset(presets), [presets]);
  const lastName = last ? (isLiveSavePreset(last.name) ? last.presentation.name : last.name) : '';
  const cardsRef = useRef<HTMLDivElement>(null);
  /** "New presentation" was chosen: its card asks for the name first. */
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  /** "Open saved presentation" was chosen: the library list replaces the cards. */
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const saved = useMemo(() => presets.filter(p => !isLiveSavePreset(p.name)).sort((a, b) => b.createdAt - a.createdAt), [presets]);
  const matches = useMemo(() => {
    const q = query.trim().toLocaleLowerCase(i18n.language);
    return q ? saved.filter(p => p.name.toLocaleLowerCase(i18n.language).includes(q)) : saved;
  }, [saved, query, i18n.language]);
  const listRef = useRef<HTMLUListElement>(null);
  /** Back from the name field or the list: the focus returns to the card it came from, once the cards are back. */
  const returnFocus = useRef<ActionId | null>(null);
  useEffect(() => {
    if (picking || naming || !returnFocus.current) return;
    cardsRef.current?.querySelector<HTMLButtonElement>(`[data-testid="welcome-${returnFocus.current}"]`)?.focus();
    returnFocus.current = null;
  }, [picking, naming]);

  // Any document change (a button here, a file opened from Explorer, a calendar link) ends the welcome.
  useEffect(() => { if (presentationId !== initialId.current) onClose(); }, [presentationId, onClose]);

  const run = async (id: ActionId, action: () => void | Promise<unknown>) => {
    if (busy) return;
    setBusy(id); playSfx('forward');
    const before = useStore.getState().presentation;
    try { await action(); } finally { setBusy(null); }
    // A cancelled dialog leaves the document as it was; keep the welcome open then.
    if (useStore.getState().presentation !== before) onClose();
  };
  const startNaming = () => {
    if (busy) return;
    setName(t('common.newPresentation'));
    setNaming(true);
    playSfx('open');
  };
  const stopNaming = () => {
    returnFocus.current = 'new';
    setNaming(false);
  };
  const startPicking = () => {
    if (busy) return;
    // Nothing saved in the app yet: the file dialog is the only way, so go straight to it.
    if (!saved.length) { void run('open', onOpen); return; }
    setQuery('');
    setPicking(true);
    playSfx('open');
  };
  const stopPicking = () => {
    returnFocus.current = 'open';
    setPicking(false);
  };
  const toggleShowOnStart = (value: boolean) => {
    setShowOnStart(value);
    try { localStorage.setItem(WELCOME_ON_START_KEY, value ? '1' : '0'); } catch { /* ignore */ }
  };

  const actions: Array<{ id: ActionId; icon: ComponentType<{ className?: string }>; title: string; description: string; disabled: boolean; onRun: () => void | Promise<unknown> }> = [
    { id: 'new', icon: FilePlus2, title: t('welcome.new'), description: t('welcome.newDesc'), disabled: false, onRun: startNaming },
    { id: 'open', icon: FolderOpen, title: t('welcome.open'), description: t('welcome.openDesc'), disabled: false, onRun: startPicking },
    { id: 'continue', icon: History, title: t('welcome.continue'), description: last ? t('welcome.continueDesc') : t('welcome.noRecent'), disabled: !last, onRun: () => (last ? onContinue(last) : undefined) },
  ];
  // The likeliest choice takes the focus: carry on with the last presentation when there is one.
  const focusId: ActionId = last ? 'continue' : 'new';
  // The saved presentations arrive just after the welcome opens: move the focus then, unless the user already moved it.
  useEffect(() => {
    if (focusId !== 'continue') return;
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && active.dataset.testid !== 'welcome-new') return;
    cardsRef.current?.querySelector<HTMLButtonElement>('[data-testid="welcome-continue"]')?.focus();
  }, [focusId]);

  /** In the list: ↓ from the search goes to the first presentation, ↑/↓ move between them. */
  const onPickerKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])];
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const down = event.key === 'ArrowDown';
    if (current < 0 && !down) return;
    event.preventDefault();
    if (current < 0) { items[0].focus(); return; }
    if (!down && current === 0) { (event.currentTarget.querySelector('input[type="search"]') as HTMLInputElement | null)?.focus(); return; }
    items[Math.min(items.length - 1, Math.max(0, current + (down ? 1 : -1)))].focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Keys stay here: slide shortcuts behind the welcome must not fire.
    event.stopPropagation();
    if (event.key === 'Escape') { if (picking) stopPicking(); else if (naming) stopNaming(); else onClose(); return; }
    // 1, 2, 3 pick a card straight away (not while typing in a field).
    const index = ['1', '2', '3'].indexOf(event.key);
    if (index >= 0 && !picking && !naming && !event.ctrlKey && !event.metaKey && !event.altKey && !(event.target instanceof HTMLInputElement && event.target.type !== 'checkbox')) {
      const action = actions[index];
      event.preventDefault();
      if (action.disabled) return;
      if (action.id === 'continue') void run(action.id, action.onRun); else action.onRun();
      return;
    }
    // Arrow keys move between the cards.
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      const cards = [...(cardsRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])];
      const current = cards.indexOf(document.activeElement as HTMLButtonElement);
      if (current < 0 || !cards.length) return;
      event.preventDefault();
      const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
      const forward = event.key === 'ArrowDown' || event.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
      cards[(current + (forward ? 1 : -1) + cards.length) % cards.length].focus();
      return;
    }
    if (event.key !== 'Tab') return;
    // Modal: Tab cycles inside the welcome instead of reaching the hidden app behind it.
    const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')];
    if (!focusable.length) return;
    const first = focusable[0], lastFocusable = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) { event.preventDefault(); lastFocusable.focus(); }
    else if (!event.shiftKey && (active === lastFocusable || !event.currentTarget.contains(active))) { event.preventDefault(); first.focus(); }
  };

  return (
    <div data-testid="welcome-page" role="dialog" aria-modal="true" aria-labelledby="welcome-title" aria-describedby="welcome-subtitle"
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-[200] overflow-y-auto bg-surface-base text-white">
      {/* Soft light behind the cards, in the app's blue. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(ellipse_at_top,rgba(59,130,246,0.14),transparent_65%)]" />
      <div className="relative mx-auto flex min-h-full w-full max-w-4xl flex-col justify-center px-6 py-10">
        <header className="mb-8 text-center">
          <h1 id="welcome-title" className="text-3xl font-semibold tracking-tight">{t('welcome.title')}</h1>
          <p id="welcome-subtitle" className="mt-2 text-base text-white/65">{t('welcome.subtitle')}</p>
        </header>

        {picking ? (
          <section data-testid="welcome-picker" aria-labelledby="welcome-picker-title" onKeyDown={onPickerKeyDown}
            className="mx-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-white/10 bg-surface-raised shadow-lg shadow-black/20">
            <div className="flex items-center gap-3 border-b border-white/10 p-3">
              <button type="button" onClick={stopPicking} aria-label={t('welcome.back')} title={t('welcome.back')}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-white/70 hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                <ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden="true" />
              </button>
              <h2 id="welcome-picker-title" className="shrink-0 text-base font-semibold">{t('welcome.open')}</h2>
              <label className="relative ms-auto block w-full max-w-[240px]">
                <span className="sr-only">{t('welcome.search')}</span>
                <Search className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-white/45" aria-hidden="true" />
                <input type="search" data-testid="welcome-picker-search" value={query} onChange={e => setQuery(e.target.value)} autoFocus placeholder={t('welcome.search')}
                  className="w-full rounded-lg border border-white/15 bg-black/30 py-1.5 pe-3 ps-8 text-sm text-white placeholder:text-white/40 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
              </label>
            </div>
            <ul ref={listRef} aria-label={t('welcome.open')} className="max-h-[min(380px,50vh)] overflow-y-auto p-2">
              {matches.map(preset => (
                <li key={preset.name}>
                  <button type="button" data-testid="welcome-picker-item" disabled={!!busy} onClick={() => void run('open', () => onContinue(preset))}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-start hover:bg-white/[0.06] focus-visible:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60 disabled:opacity-50">
                    <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-xl ring-1', TONES.open.tile)}><FileText className="h-5 w-5" aria-hidden="true" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-white/90">{preset.name}</span>
                      <span className="block truncate text-xs text-white/55">{t('library.slideCount', { count: preset.presentation.slides.length })} · {timeAgo(preset.createdAt, i18n.language)}</span>
                    </span>
                  </button>
                </li>
              ))}
              {!matches.length && <li className="px-3 py-8 text-center text-sm text-white/55">{t('welcome.noMatch')}</li>}
            </ul>
            <div className="flex items-center justify-between gap-3 border-t border-white/10 px-3 py-2.5">
              <span className="text-xs text-white/50">{t('welcome.savedCount', { count: saved.length })}</span>
              <button type="button" data-testid="welcome-picker-file" disabled={!!busy} onClick={() => void run('open', onOpen)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-sm text-white/80 hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50">
                {busy === 'open' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FolderOpen className="h-4 w-4" aria-hidden="true" />}{t('welcome.browseFile')}
              </button>
            </div>
          </section>
        ) : (
        <div ref={cardsRef} className="grid gap-4 sm:grid-cols-3">
          {actions.map(({ id, icon: Icon, title, description, disabled, onRun }, index) => {
            const tone = TONES[id];
            const loading = busy === id;
            if (id === 'new' && naming) return (
              <form key={id} data-testid="welcome-new-form" onSubmit={(event) => { event.preventDefault(); void run('new', () => onNew(name)); }}
                className="relative flex min-h-[200px] flex-col overflow-hidden rounded-2xl border border-blue-400/60 bg-surface-raised p-5 shadow-lg shadow-black/20 ring-2 ring-blue-500/30">
                <span aria-hidden="true" className={cn('pointer-events-none absolute inset-0 bg-gradient-to-b to-transparent', tone.glow)} />
                <span className={cn('relative grid h-14 w-14 place-items-center rounded-2xl ring-1', tone.tile)}>
                  {loading ? <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" /> : <Icon className="h-7 w-7" aria-hidden="true" />}
                </span>
                <label htmlFor="welcome-new-name" className="relative mt-5 block text-lg font-semibold leading-snug">{t('welcome.nameLabel')}</label>
                <input id="welcome-new-name" data-testid="welcome-new-name" type="text" value={name} maxLength={120} autoFocus disabled={loading}
                  onFocus={(event) => event.currentTarget.select()} onChange={(event) => setName(event.target.value)}
                  placeholder={t('common.newPresentation')}
                  className="relative mt-2 w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-base text-white placeholder:text-white/35 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40" />
                <span className="relative mt-auto flex items-center justify-end gap-2 pt-4">
                  <button type="button" onClick={stopNaming} disabled={loading} className="rounded-lg px-3 py-1.5 text-sm text-white/70 hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">{t('common.cancel')}</button>
                  <button type="submit" data-testid="welcome-new-create" disabled={loading} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 disabled:opacity-60">
                    {t('welcome.create')}<ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                  </button>
                </span>
              </form>
            );
            return (
              <button key={id} type="button" data-testid={`welcome-${id}`} autoFocus={id === focusId}
                disabled={disabled || (!!busy && !loading)} aria-busy={loading || undefined}
                aria-keyshortcuts={String(index + 1)}
                onClick={() => (id === 'continue' ? void run(id, onRun) : onRun())}
                className={cn(
                  'group relative flex min-h-[200px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-surface-raised p-5 text-start shadow-lg shadow-black/20',
                  'transition-[transform,border-color,background-color] duration-150 motion-safe:hover:-translate-y-0.5 hover:bg-white/[0.05]',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 motion-safe:active:scale-[0.98]',
                  'disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:translate-y-0 disabled:hover:border-white/10 disabled:hover:bg-surface-raised',
                  tone.hover,
                )}>
                <span aria-hidden="true" className={cn('pointer-events-none absolute inset-0 bg-gradient-to-b to-transparent opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100', tone.glow)} />
                <span className="relative flex items-start justify-between">
                  <span className={cn('grid h-14 w-14 place-items-center rounded-2xl ring-1', tone.tile)}>
                    {loading ? <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" /> : <Icon className="h-7 w-7" aria-hidden="true" />}
                  </span>
                  <kbd aria-hidden="true" className="rounded-md border border-white/15 bg-black/30 px-2 py-0.5 font-mono text-xs text-white/60">{index + 1}</kbd>
                </span>
                <span className="relative mt-5 block text-lg font-semibold leading-snug">{title}</span>
                <span className="relative mt-1 block text-sm leading-relaxed text-white/60">{description}</span>
                {id === 'continue' && last && (
                  <span className="relative mt-auto block min-w-0 pt-4">
                    <span className="block truncate rounded-lg bg-white/[0.06] px-2.5 py-1.5 text-sm font-medium text-white/90" title={lastName}>{lastName}</span>
                    <span className="mt-1.5 block truncate text-xs text-white/55">
                      {t('library.slideCount', { count: last.presentation.slides.length })} · {timeAgo(last.createdAt, i18n.language)}
                    </span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        )}

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 text-sm text-white/65">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={showOnStart} onChange={e => toggleShowOnStart(e.target.checked)} className="h-4 w-4 accent-blue-500" />
            {t('welcome.showOnStart')}
          </label>
          <span className={cn('hidden text-xs text-white/50 sm:inline', (picking || naming) && 'invisible')}>{t('welcome.keysHint')}</span>
          <button type="button" data-testid="welcome-skip" onClick={onClose} className="rounded-md px-2 py-1 hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">{t('welcome.skip')}</button>
        </footer>
      </div>
    </div>
  );
}
