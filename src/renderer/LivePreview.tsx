import { hymnCreditFontSize, formatHymnCredit, readHymnAuthorPosition, readHymnAuthorSize } from './hymnAuthorSettings';
import { RangeVideo } from './components/RangeVideo';
import BackgroundDim from './components/BackgroundDim';
import { AnimatedGradientBackground } from './components/AnimatedGradientBackground';
import { VideoOverlayLayer } from './components/VideoOverlayLayer';
import { SlideImage } from './components/SlideImage';
import { loadGoogleFont, slideFonts } from './fontLoader';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Slide, SlideStyles } from './types';
import { getSlideDisplayContent } from '../shared/slideContent';
import { cn } from './utils';
import { resolveCanvasSource } from './canvasSource';
import { SLIDE_REFERENCE_WIDTH, ANIM_MAP } from './constants';
import CountdownRenderer from './CountdownRenderer';
import ScreenCaptureRenderer from './ScreenCaptureRenderer';
import LiveSourceRenderer from './live/LiveSourceRenderer';
import CaptionsRenderer from './components/CaptionsRenderer';
import { useTranslation } from 'react-i18next';
import { WatermarkOverlay } from './components/WatermarkOverlay';
import { useWatermarkStore } from './state/useWatermarkStore';
import { textItemInsets } from '../shared/canvasLayout';

export interface LivePreviewProps {
  partTransition?: { from: Slide; incoming?: string; outgoing?: string };
  watermarkConfig?: import('./types').WatermarkConfig;
  hymnAuthorPosition?: import('./types').Position;
  hymnAuthorSize?: number;
  slide: Slide | undefined;
  size?: 'preview' | 'projector';
  volume?: number;
  muted?: boolean;
  isActive?: boolean;
}

// ─── Loop Renderer ──────────────────────────────────────────────────────────

function LoopRenderer({ slide, width, height, isActive = true, volume = 1, muted = false }: { slide: Slide; width: number; height: number; isActive?: boolean; volume?: number; muted?: boolean }) {
  const { t } = useTranslation();
  const [currentIndex, setCurrentIndex] = useState(0);
  const [transition, setTransition] = useState<{ from: number; to: number } | null>(null);
  const items = useMemo(() => slide.loopItems ?? [], [slide.loopItems]);
  const currentItem = items[currentIndex];
  const loopTr = slide.loopTransition;
  const trType = loopTr?.type ?? 'none';
  const trDuration = loopTr?.duration ?? 400;
  const anim = ANIM_MAP[trType];

  const advanceToNext = useCallback(() => {
    if (!items.length) return;
    const nextIndex = (currentIndex + 1) % items.length;
    // A single item has no next frame: fading it out would only reveal black.
    if (nextIndex === currentIndex) return;
    const nextItem = items[nextIndex];
    const shouldAnimate =
      currentItem?.type !== 'video' &&
      nextItem?.type !== 'video' &&
      trType !== 'none' &&
      trDuration > 0;

    setTransition(shouldAnimate ? { from: currentIndex, to: nextIndex } : null);
    setCurrentIndex(nextIndex);
  }, [currentIndex, currentItem?.type, items, trDuration, trType]);


  useEffect(() => {
    if (!items.length || !currentItem || !isActive) return;
    // A full-duration video advances from its native `ended` event. Do not
    // start a second timer here, otherwise the old manual duration adds a
    // visible pause after the video has already finished.
    if (currentItem.type === 'video' && currentItem.useVideoDuration) return;
    const timer = setTimeout(advanceToNext, currentItem.duration || 5000);
    return () => clearTimeout(timer);
  }, [advanceToNext, currentItem, items.length, isActive]);

  useEffect(() => {
    if (!transition) return;
    const timer = setTimeout(() => setTransition(null), trDuration + 50);
    return () => clearTimeout(timer);
  }, [transition, trDuration]);

  if (!items.length) {
    return (
      <div className="bg-black flex items-center justify-center" style={{ width, height }}>
        <span className="text-white/60 text-sm">{t('loop.noItems')}</span>
      </div>
    );
  }

  if (!currentItem) return null;

  return (
    <div className="relative overflow-hidden bg-black" style={{ width, height }}>
      {items.map((item, index) => {
        const isCurrent = index === currentIndex;
        const isOutgoing = transition?.from === index;
        const isIncoming = transition?.to === index;
        const isVisible = isCurrent || isOutgoing;
        const animation = isOutgoing
          ? anim.out && `${anim.out} ${trDuration}ms ease forwards`
          : isIncoming
            ? anim.in && `${anim.in} ${trDuration}ms ease forwards`
            : undefined;

        return (
          <div
            key={item.id}
            className="absolute inset-0"
            data-slide-transition=""
            aria-hidden={!isVisible}
            style={{
              zIndex: isIncoming ? 2 : isOutgoing ? 1 : 0,
              opacity: isVisible ? 1 : 0,
              pointerEvents: isVisible ? 'auto' : 'none',
              animation: animation || undefined,
            }}
          >
            {item.type === 'image' ? (
              // A raw file:// src is blocked by webSecurity from the http(s) renderer origin, so
              // stream local files through the media protocol like every other image slide.
              <img src={resolveCanvasSource(item.mediaUrl, false).url} className="w-full h-full object-contain" alt="" />
            ) : (
              <LoopVideoPlayer
                onEnded={
                  item.type === 'video' && item.useVideoDuration && isCurrent && isActive
                    ? advanceToNext
                    : undefined
                }
                mediaUrl={resolveCanvasSource(item.mediaUrl, false).url}
                isActive={isActive && isCurrent}
                preload={isCurrent || index === (currentIndex + 1) % items.length ? 'auto' : 'metadata'}
                volume={volume}
                muted={muted}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function LoopVideoPlayer({ mediaUrl, isActive = true, preload = 'auto', volume = 1, muted = false, onEnded }: { mediaUrl: string; isActive?: boolean; preload?: 'none' | 'metadata' | 'auto'; volume?: number; muted?: boolean; onEnded?: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  // Apply volume/muted (global media controls) — previously loop videos
  // always played at full volume and ignored the M key and volume slider.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = muted;
  }, [volume, muted]);

  // Reset only when a player receives a genuinely different source. The
  // current player is moved into the outgoing layer during a transition; a
  // reset here would replace its live frame with the video's first frame.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    try {
      video.currentTime = 0;
    } catch {
      // The media may not have metadata yet; playback will still start at 0.
    }
  }, [mediaUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (isActive) {
      if (video.ended || (Number.isFinite(video.duration) && video.currentTime >= video.duration - 0.05)) {
        try {
          video.currentTime = 0;
        } catch {
          // The browser will restart the ended media at its beginning.
        }
      }
      video.play().catch(() => {});
    } else {
      // Freeze the last decoded frame while the outgoing layer animates away.
      video.pause();
    }
  }, [isActive]);

  return (
    <video
      ref={videoRef}
      src={mediaUrl}
      preload={preload}
      playsInline
      loop={!onEnded}
      onEnded={onEnded}
      className="w-full h-full object-contain"
    />
  );
}

export const LivePreview = memo(({ slide, size = 'preview', volume = 1, muted = false, isActive = true, watermarkConfig, hymnAuthorPosition, hymnAuthorSize, partTransition }: LivePreviewProps) => {
  const [videoPosition, setVideoPosition] = useState({ id: '', seconds: 0 });
  useEffect(() => { if (slide) slideFonts(slide).forEach(family => { void loadGoogleFont(family); }); }, [slide]);
  const outerRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0, scale: 1 });
  const storedWatermark = useWatermarkStore((s) => s.config);
  const wmConfig = watermarkConfig ?? storedWatermark;

  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;

    const update = () => {
      const parentW = el.clientWidth;
      const parentH = el.clientHeight;
      if (parentW === 0 || parentH === 0) return;

      // 16:9 hedef oran
      const targetRatio = 16 / 9;
      const parentRatio = parentW / parentH;

      let w, h;
      if (parentRatio > targetRatio) {
        // Screen wider — scale by height
        h = parentH;
        w = h * targetRatio;
      } else {
        // Screen taller — scale by width
        w = parentW;
        h = w / targetRatio;
      }

      setDimensions({
        width: w,
        height: h,
        scale: w / SLIDE_REFERENCE_WIDTH
      });
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (!slide) return null;

  const { scale, width, height } = dimensions;

  // Content layer — always 16:9 and centered
  const renderContent = () => {
    if ((slide.type === 'text' || slide.type === 'image') && slide.items?.length) {
      return (
        <div
          className="relative overflow-hidden"
          style={{ 
            width: `${width}px`, 
            height: `${height}px`,
            backgroundColor: slide.styles?.backgroundColor ?? '#000000',
            backgroundImage: slide.styles?.backgroundImage ? `url(${resolveCanvasSource(slide.styles.backgroundImage, false).url})` : undefined,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          }}
        >
          <AnimatedGradientBackground recipe={slide.styles?.generatedBackground} active={isActive} />
          {slide.styles?.backgroundVideo && (
            <video
              src={resolveCanvasSource(slide.styles.backgroundVideo, false).url}
              autoPlay
              loop
              muted
              className="absolute inset-0 w-full h-full object-cover pointer-events-none"
            />
          )}
          <BackgroundDim value={slide.styles?.backgroundDim} />
          {slide.items.filter(item => item.visible !== false).map(item => {
            const inset = textItemInsets(item.textStyles?.insetPercent,
              width * item.width / 100, height * item.height / 100, 8 * scale);
            const borderWidth = item.borderWidth || 0;
            const borderStyle = borderWidth > 0
              ? `${borderWidth * scale}px solid ${item.borderColor || '#ffffff'}`
              : undefined;
            const borderRadius = item.borderRadius
              ? `${item.borderRadius * scale}px`
              : undefined;

            return (
            <div
              key={item.id}
              className="absolute overflow-hidden"
              style={{
                left: `${item.x}%`, top: `${item.y}%`,
                width: `${item.width}%`, height: `${item.height}%`,
                transform: item.rotation ? `rotate(${item.rotation}deg)` : undefined,
                transformOrigin: item.rotation ? 'center center' : undefined,
                zIndex: item.zIndex || 0,
                border: borderStyle,
                borderRadius,
              }}
            >
              {item.type === 'image' ? <SlideImage src={item.mediaUrl} styles={item.imageStyles} /> : (
                <div
                  className="w-full h-full overflow-hidden flex justify-center"
                  style={{
                    padding:         `${inset.vertical}px ${inset.horizontal}px`,
                    alignItems:      item.textStyles?.verticalAlign === 'top' ? 'flex-start' : item.textStyles?.verticalAlign === 'bottom' ? 'flex-end' : 'center',
                    textAlign:       item.textStyles?.textAlign || 'center',
                  }}
                >
                  <span
                    data-gradient-text=""
                    style={{
                      textTransform:   item.textStyles?.textTransform || 'none',
                      color:           item.textStyles?.textColor ?? '#ffffff',
                      fontSize:        `${Math.max(4, item.textStyles?.fontSize || 32) * scale}px`,
                      fontFamily:      item.textStyles?.fontFamily,
                      fontWeight:      item.textStyles?.fontWeight || 'normal',
                      fontStyle:       item.textStyles?.fontStyle || 'normal',
                      letterSpacing:   item.textStyles?.letterSpacing ? `${item.textStyles.letterSpacing * scale}px` : undefined,
                      lineHeight:      item.textStyles?.lineHeight || 1.25,
                      backgroundColor: item.textStyles?.textHighlight && item.textStyles.textHighlight !== 'transparent'
                        ? item.textStyles.textHighlight
                        : (item.textStyles?.backgroundColor ?? 'transparent'),
                      textDecoration:  item.textStyles?.textDecoration || undefined,
                      textShadow:      item.textStyles?.textShadow
                        ? `${item.textStyles.textShadow.color || '#000'} ${(item.textStyles.textShadow.offsetX || 0) * scale}px ${(item.textStyles.textShadow.offsetY || 0) * scale}px ${(item.textStyles.textShadow.blur || 0) * scale}px`
                        : undefined,
                      WebkitTextStroke: item.textStyles?.textStroke
                        ? `${(item.textStyles.textStroke.width || 0) * scale}px ${item.textStyles.textStroke.color}`
                        : undefined,
                      whiteSpace:      'pre-wrap',
                      width:           '100%',
                      display:         'block',
                    }}
                  >
                    {item.content}
                  </span>
                </div>
              )}
            </div>
            );
          })}
          <WatermarkOverlay slide={slide!} config={wmConfig} />
        </div>
      );
    }

    if (slide.type === 'image') {
      const s: Partial<SlideStyles> = slide.styles || {};
      const cssFilter = [
        s.imageBrightness !== 1 && s.imageBrightness !== undefined ? `brightness(${s.imageBrightness})` : null,
        s.imageContrast !== 1 && s.imageContrast !== undefined ? `contrast(${s.imageContrast})` : null,
        s.imageGrayscale ? `grayscale(${s.imageGrayscale})` : null,
        s.imageSepia ? `sepia(${s.imageSepia})` : null,
        s.imageBlur ? `blur(${s.imageBlur}px)` : null,
      ].filter(Boolean).join(' ') || undefined;

      const flipTransform = [
        s.imageFlipX ? 'scaleX(-1)' : '',
        s.imageFlipY ? 'scaleY(-1)' : '',
      ].filter(Boolean).join(' ');

      const objectFitClass =
        s.objectFit === 'cover' ? 'object-cover'
          : s.objectFit === 'fill' ? 'object-fill'
            : 'object-contain';

      return (
        <div className="relative overflow-hidden" style={{ width: `${width}px`, height: `${height}px` }}>
          <img
            src={slide.mediaUrl ? resolveCanvasSource(slide.mediaUrl, false).url : undefined}
            className={cn('w-full h-full', objectFitClass)}
            style={{
              opacity: s.opacity ?? 1,
              filter: cssFilter,
              transform: flipTransform || undefined,
            }}
            alt=""
          />
          <WatermarkOverlay slide={slide!} config={wmConfig} />
        </div>
      );
    }

    if (slide.type === 'video') {
      return (
        <div className="relative overflow-hidden" style={{ width: `${width}px`, height: `${height}px` }}>
          <RangeVideo
            key={slide.id}
            src={slide.mediaUrl}
            playback={slide.videoPlayback}
            active={isActive}
            autoplay
            className={cn('w-full h-full', slide.styles?.objectFit === 'cover' ? 'object-cover' : 'object-contain')}
            volume={volume}
            muted={muted}
            onPosition={slide.videoOverlays?.length ? seconds => setVideoPosition(previous => previous.id === slide.id && previous.seconds === seconds ? previous : { id: slide.id, seconds }) : undefined}
          />
          <VideoOverlayLayer overlays={slide.videoOverlays} position={videoPosition.id === slide.id ? videoPosition.seconds : slide.videoPlayback?.startSeconds ?? 0} />
          <WatermarkOverlay slide={slide!} config={wmConfig} />
        </div>
      );
    }

    if (slide.type === 'countdown') {
      return (
        <div className="relative" style={{ width: `${width}px`, height: `${height}px` }}>
          <CountdownRenderer slide={slide} size={size} />
          <WatermarkOverlay slide={slide!} config={wmConfig} />
        </div>
      );
    }

    if (slide.type === 'screen') {
      return (
        <div className="bg-black flex items-center justify-center relative" style={{ width: `${width}px`, height: `${height}px` }}>
          {slide.liveSource ? (
            <LiveSourceRenderer source={slide.liveSource} fit={slide.styles?.objectFit ?? 'contain'} volume={volume} muted={muted} />
          ) : (
            <ScreenCaptureRenderer
              sourceId={slide.mediaUrl}
              sourceName={slide.content}
              volume={volume}
              muted={muted}
            />
          )}
          <WatermarkOverlay slide={slide!} config={wmConfig} />
        </div>
      );
    }

    if (slide.type === 'loop') {
      return (
        <div className="relative" style={{ width: `${width}px`, height: `${height}px` }}>
          <LoopRenderer slide={slide} width={width} height={height} isActive={isActive} volume={volume} muted={muted} />
          <WatermarkOverlay slide={slide!} config={wmConfig} />
        </div>
      );
    }

    if (slide.type === 'captions') {
      return (
        <div className="relative" style={{ width: `${width}px`, height: `${height}px` }}>
          <CaptionsRenderer slide={slide} width={width} height={height} scale={scale} />
          <WatermarkOverlay slide={slide!} config={wmConfig} />
        </div>
      );
    }

    const styles: Partial<SlideStyles> = slide.styles || {};
    const displayContent = getSlideDisplayContent(slide);
    const hymnCredit = formatHymnCredit(slide.group);
    const fontSize = styles.fontSize || 48;
    const fontWeight = styles.fontWeight || 'bold';
    const textAlign = styles.textAlign || 'center';
    const verticalAlign = styles.verticalAlign || 'center';
    const alignItemsMap: Record<string, string> = { top: 'flex-start', center: 'center', bottom: 'flex-end' };
    const textLayer = (content: string) => (
      <p data-gradient-text="" className="whitespace-pre-wrap leading-snug relative z-10" style={{
        textTransform: styles.textTransform || 'none', fontSize: `${fontSize * scale}px`,
        color: styles.textColor ?? '#fff',
        backgroundColor: styles.textHighlight && styles.textHighlight !== 'transparent' ? styles.textHighlight : undefined,
        WebkitTextStroke: styles.textStroke?.width ? `${styles.textStroke.width * scale}px ${styles.textStroke.color}` : undefined,
        fontWeight, fontStyle: styles.fontStyle || 'normal', fontFamily: styles.fontFamily || 'inherit',
        lineHeight: styles.lineHeight || 1.3, width: '100%', boxSizing: 'border-box',
        padding: `${54 * scale}px ${96 * scale}px`,
      }}>{content}</p>
    );

    return (
      <div
        className="flex relative overflow-hidden"
        style={{
          width: `${width}px`,
          height: `${height}px`,
          backgroundColor: styles.backgroundColor ?? '#000',
          backgroundImage: styles.backgroundImage ? `url(${resolveCanvasSource(styles.backgroundImage, false).url})` : undefined,
          backgroundSize: 'cover', backgroundPosition: 'center',
          textAlign: textAlign as CSSProperties['textAlign'],
          alignItems: alignItemsMap[verticalAlign] || 'center',
          justifyContent: 'center',
        }}
      >
        <AnimatedGradientBackground recipe={slide.styles?.generatedBackground} active={isActive} />
        {styles.backgroundVideo && (
          <video
            src={resolveCanvasSource(styles.backgroundVideo, false).url}
            autoPlay
            loop
            muted
            className="absolute inset-0 w-full h-full object-cover pointer-events-none"
          />
        )}
        <BackgroundDim value={styles.backgroundDim} />
        {partTransition ? <>
          <div key={'out-' + partTransition.from.activePart} data-slide-transition="" data-part-transition="outgoing" aria-hidden="true"
            className="absolute inset-0 flex z-10" style={{ alignItems: alignItemsMap[verticalAlign] || 'center', animation: partTransition.outgoing }}>
            {textLayer(getSlideDisplayContent(partTransition.from))}
          </div>
          <div key={'in-' + slide.activePart} data-slide-transition="" data-part-transition="incoming"
            className="absolute inset-0 flex z-10" style={{ alignItems: alignItemsMap[verticalAlign] || 'center', animation: partTransition.incoming }}>
            {textLayer(displayContent)}
          </div>
        </> : textLayer(displayContent)}
        {hymnCredit && (() => {
          const pos = hymnAuthorPosition ?? readHymnAuthorPosition();
          const sizePct = hymnAuthorSize ?? readHymnAuthorSize();
          const isTop    = pos.startsWith('top');
          const isBottom = !isTop;
          const isLeft   = pos.endsWith('left');
          const isRight  = pos.endsWith('right');
          const isCenter = pos.endsWith('center');

          const watermarkAtBottomCenter = wmConfig.enabled && wmConfig.logoDataUrl && wmConfig.position === 'bottom-center';
          const watermarkAtSide = wmConfig.enabled && wmConfig.logoDataUrl &&
            (wmConfig.position === 'bottom-left' || wmConfig.position === 'bottom-right');

          const edgeOffset = (isBottom && watermarkAtBottomCenter ? 13 : 3) * scale;
          const sidePad    = (watermarkAtSide && isBottom ? 28 : 20) * scale;

          const posStyle: React.CSSProperties = {
            position: 'absolute',
            zIndex: 10,
            fontSize: `${hymnCreditFontSize(sizePct, scale)}px`,
            color: styles.textColor || '#fff',
            opacity: 0.7,
            padding: `${20 * scale}px ${sidePad}px`,
            ...(isTop    ? { top:    edgeOffset } : { bottom: edgeOffset }),
            ...(isLeft   ? { left: 0, textAlign: 'left'   as const } : {}),
            ...(isRight  ? { right: 0, textAlign: 'right'  as const } : {}),
            ...(isCenter ? { left: 0, right: 0, textAlign: 'center' as const } : {}),
          };

          return <span style={posStyle}>{hymnCredit}</span>;
        })()}
        <WatermarkOverlay slide={slide!} config={wmConfig} />
      </div>
    );
  };

  return (
    <div 
      ref={outerRef} 
      className="slide-surface w-full h-full flex items-center justify-center overflow-hidden"
      style={{ backgroundColor: '#000' }}
    >
      {renderContent()}
    </div>
  );
});
LivePreview.displayName = 'LivePreview';
