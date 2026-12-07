import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { subscribeOutputFrames, subscribeSourcePreview } from './ndiHooks';
import { cn } from '../utils';
import { CHECKERBOARD } from './checkerboard';
import { subscribeEncodedVideo } from './phoneVideo';
import { phoneKey, type PhoneSourceInfo } from '../../shared/phoneLink';
import type { WindowSourceInfo } from '../../shared/ndiStudio';
import { keepOpen, openWindowStream } from '../live/liveCapture';


export function Panel({ title, icon, actions, children, className }: { title?: ReactNode; icon?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-xl border border-white/[0.08] bg-white/[0.025]', className)}>
      {(title || actions) && (
        <header className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
          {icon && <span className="text-white/50" aria-hidden="true">{icon}</span>}
          {title && <h3 className="text-[12px] font-semibold text-white/85 flex-1 min-w-0 truncate">{title}</h3>}
          {actions}
        </header>
      )}
      <div className="px-3 pb-2.5">{children}</div>
    </section>
  );
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  const id = useId();
  return (
    <label htmlFor={id} className={cn('flex items-start gap-2.5 py-1.5 cursor-pointer select-none', disabled && 'opacity-40 cursor-not-allowed')}>
      <span className="relative mt-0.5 shrink-0">
        <input id={id} type="checkbox" role="switch" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span className="block h-[18px] w-8 rounded-full bg-white/15 transition-colors peer-checked:bg-blue-500 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-400" />
        <span className="absolute left-0.5 top-0.5 h-[14px] w-[14px] rounded-full bg-white shadow transition-transform peer-checked:translate-x-[14px]" />
      </span>
      <span className="min-w-0">
        <span className="block text-[12px] text-white/85">{label}</span>
        {hint && <span className="block text-[11px] leading-snug text-white/45">{hint}</span>}
      </span>
    </label>
  );
}

export function SliderRow({ label, value, min, max, step = 0.01, onChange, format, resetTo, disabled }: {
  label: ReactNode; value: number; min: number; max: number; step?: number; onChange: (value: number) => void;
  format?: (value: number) => string; resetTo?: number; disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={cn('py-1', disabled && 'opacity-40')}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[11px] text-white/60">{label}</label>
        <button
          type="button"
          disabled={disabled || resetTo === undefined || value === resetTo}
          onClick={() => resetTo !== undefined && onChange(resetTo)}
          className="font-mono text-[11px] text-white/70 tabular-nums rounded px-1 hover:bg-white/10 disabled:hover:bg-transparent"
          title={resetTo !== undefined ? String(format ? format(resetTo) : resetTo) : undefined}
        >
          {format ? format(value) : value.toFixed(2)}
        </button>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-blue-500 h-1.5"
      />
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, size = 'sm', label }: {
  value: T; options: Array<{ value: T; label: ReactNode; icon?: ReactNode; title?: string }>; onChange: (value: T) => void; size?: 'sm' | 'md'; label?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-white/10 bg-black/25 p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          title={option.title}
          aria-label={option.label ? undefined : option.title}
          onClick={() => onChange(option.value)}
          className={cn(
            'flex items-center gap-1.5 rounded-md font-semibold transition-colors',
            size === 'md' ? 'px-3 py-1.5 text-xs' : 'px-2 py-1 text-[11px]',
            value === option.value ? 'bg-white/15 text-white shadow-sm' : 'text-white/55 hover:text-white hover:bg-white/5',
          )}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function SelectRow({ label, value, onChange, children, disabled }: { label: ReactNode; value: string; onChange: (value: string) => void; children: ReactNode; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="py-1">
      <label htmlFor={id} className="block text-[11px] text-white/60 mb-1">{label}</label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-8 rounded-md border border-white/10 bg-black/30 px-2 text-[12px] text-white/90 outline-none focus:border-blue-500/70 disabled:opacity-40"
      >
        {children}
      </select>
    </div>
  );
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'live' | 'ok' | 'warn' | 'info' | 'alpha'; children: ReactNode }) {
  const tones = {
    neutral: 'bg-white/10 text-white/70',
    live: 'bg-red-600/30 text-red-200',
    ok: 'bg-emerald-600/25 text-emerald-200',
    warn: 'bg-amber-500/20 text-amber-200',
    info: 'bg-blue-500/20 text-blue-200',
    alpha: 'bg-fuchsia-500/20 text-fuchsia-200',
  } as const;
  return <span className={cn('inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide', tones[tone])}>{children}</span>;
}

/** Live thumbnail of a received NDI source (alpha shows over the checkerboard). */
/** Draws a tightly packed RGBA frame (straight alpha) into a canvas sized to it. */
function drawRgba(canvas: HTMLCanvasElement | null, frame: { data: Uint8Array; width: number; height: number }): boolean {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return false;
  if (canvas.width !== frame.width) canvas.width = frame.width;
  if (canvas.height !== frame.height) canvas.height = frame.height;
  const pixels = new Uint8ClampedArray(frame.data.buffer as ArrayBuffer, frame.data.byteOffset, frame.data.byteLength);
  ctx.putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
  return true;
}

/** A network source's picture: thumbnails a few times a second, or every frame when it is live. */
export function NdiThumb({ source, className }: { source: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hasFrame, setHasFrame] = useState(false);
  useEffect(() => {
    setHasFrame(false);
    let shown = false;
    return subscribeSourcePreview(source, (frame) => {
      if (drawRgba(ref.current, frame) && !shown) { shown = true; setHasFrame(true); }
    });
  }, [source]);
  return (
    <div className={cn('relative aspect-video overflow-hidden rounded-md', className)} style={CHECKERBOARD}>
      <canvas ref={ref} className={cn('absolute inset-0 h-full w-full object-contain transition-opacity', hasFrame ? 'opacity-100' : 'opacity-0')} />
      {!hasFrame && <div className="absolute inset-0 grid place-items-center"><span className="h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-white/70" /></div>}
    </div>
  );
}

/**
 * A phone camera's live picture, decoded in this window (hardware). Drawn at most ~30 times a second
 * into a canvas sized to the box, so a small thumbnail costs little.
 */
export function PhoneThumb({ source, ...rest }: { source: Pick<PhoneSourceInfo, 'host' | 'port'> } & Omit<EncodedThumbProps, 'sourceKey'>) {
  return <EncodedThumb sourceKey={phoneKey(source)} {...rest} />;
}

interface EncodedThumbProps {
  sourceKey: string;
  className?: string;
  mirror?: boolean;
  /** How the picture fills the box (a studio layer's fit); 'contain' by default. */
  fit?: 'cover' | 'contain' | 'stretch';
  /** No black behind the picture: the bars show what is underneath, as on the output. */
  transparent?: boolean;
}

const THUMB_FIT = { cover: 'object-cover', contain: 'object-contain', stretch: 'object-fill' } as const;

/** A source main forwards as H.264 (a phone, a capture card read through ffmpeg). */
export function EncodedThumb({ sourceKey, className, mirror, fit = 'contain', transparent = false }: EncodedThumbProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hasFrame, setHasFrame] = useState(false);
  useEffect(() => {
    setHasFrame(false);
    let shown = false;
    return subscribeEncodedVideo(sourceKey, (frame) => {
      const canvas = ref.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      const w = Math.max(160, Math.min(960, Math.round(canvas.clientWidth * (window.devicePixelRatio || 1))));
      const h = Math.round((w * frame.displayHeight) / Math.max(1, frame.displayWidth));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.drawImage(frame, 0, 0, w, h);
      if (!shown) { shown = true; setHasFrame(true); }
    });
  }, [sourceKey]);
  return (
    <div className={cn('relative aspect-video overflow-hidden rounded-md', transparent ? 'bg-transparent' : 'bg-black', className)}>
      <canvas ref={ref} className={cn('absolute inset-0 h-full w-full transition-opacity', THUMB_FIT[fit], hasFrame ? 'opacity-100' : 'opacity-0')} style={mirror ? { transform: 'scaleX(-1)' } : undefined} />
      {!hasFrame && <div className="absolute inset-0 grid place-items-center"><span className="h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-white/70" /></div>}
    </div>
  );
}

/** A live picture of a window or display of this computer (a mirrored phone screen). */
export function WindowThumb({ source, className }: { source: WindowSourceInfo; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<'loading' | 'live' | 'error'>('loading');
  const { id, name } = source;
  useEffect(() => {
    const video = ref.current;
    if (!video || (!id && !name)) return;
    setState('loading');
    const stop = keepOpen(() => openWindowStream({ id, name }, 15), (media) => {
      video.srcObject = media;
      void video.play().catch(() => {});
      setState('live');
    }, () => setState('error'));
    return () => { stop(); video.srcObject = null; };
  }, [id, name]);
  return (
    <div className={cn('relative aspect-video overflow-hidden rounded-md bg-black', className)}>
      <video ref={ref} muted playsInline className="absolute inset-0 h-full w-full object-contain" />
      {state === 'loading' && <div className="absolute inset-0 grid place-items-center"><span className="h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-white/70" /></div>}
      {state === 'error' && <div className="absolute inset-0 grid place-items-center text-[10px] text-white/55">—</div>}
    </div>
  );
}

/** What an NDI output sends, drawn from raw RGBA frames made by its sender (no image encoding). */
export function OutputPicture({ outputId, className }: { outputId: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => subscribeOutputFrames(outputId, (frame) => { drawRgba(ref.current, frame); }), [outputId]);
  return <canvas ref={ref} className={className} />;
}

/** Small live camera picture for choosing a device (opens its own low-resolution stream). */
export function CameraThumb({ deviceId, className, mirror }: { deviceId: string; className?: string; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<'loading' | 'live' | 'error'>('loading');
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    setState('loading');
    void navigator.mediaDevices?.getUserMedia({ audio: false, video: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), width: { ideal: 320 }, height: { ideal: 180 }, frameRate: { ideal: 15 } } })
      .then((media) => {
        if (stopped) { media.getTracks().forEach((t) => t.stop()); return; }
        stream = media;
        if (ref.current) { ref.current.srcObject = media; void ref.current.play().catch(() => {}); }
        setState('live');
      })
      .catch(() => setState('error'));
    return () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [deviceId]);
  return (
    <div className={cn('relative aspect-video overflow-hidden rounded-md bg-black', className)}>
      <video ref={ref} muted playsInline className="absolute inset-0 h-full w-full object-cover" style={mirror ? { transform: 'scaleX(-1)' } : undefined} />
      {state === 'loading' && <div className="absolute inset-0 grid place-items-center"><span className="h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-white/70" /></div>}
      {state === 'error' && <div className="absolute inset-0 grid place-items-center text-[10px] text-white/55">—</div>}
    </div>
  );
}

export function LevelMeter({ level, label }: { level: number; label?: string }) {
  const pct = Math.round(Math.min(1, level) * 100);
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-white/10" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <div
        className={cn('h-full rounded-full transition-[width] duration-75', pct > 90 ? 'bg-red-500' : pct > 70 ? 'bg-amber-400' : 'bg-emerald-500')}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
