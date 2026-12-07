import type { Slide } from './types';
import { DEFAULT_STYLES } from './defaultSlideStyles';
import { splitHymnLyrics } from './hymnSplit';
import { splitChordProParts } from './hymnLyrics';
import { makeSlideId } from './utils';

// Pure slide construction shared by the app's own "add" commands and the MCP tools,
// so a verse, hymn or countdown looks the same however it was added. Nothing here
// touches the presentation, the selection or the live output.

export const createSlide = (type: Slide['type'], overrides: Partial<Slide> = {}): Slide => ({
  id: makeSlideId(),
  type,
  content: '',
  ...overrides,
  styles: { ...(overrides.styles ?? DEFAULT_STYLES), backgroundExplicit: overrides.styles?.backgroundExplicit ??
    !!(overrides.styles?.backgroundColor || overrides.styles?.backgroundImage || overrides.styles?.backgroundVideo || overrides.styles?.backgroundGradient) },
});

const HYMN_COLORS = [
  '#e11d48', '#ea580c', '#d97706', '#65a30d', '#16a34a',
  '#0891b2', '#0284c7', '#6366f1', '#8b5cf6', '#db2777',
];

function getHymnColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = id.charCodeAt(i) + ((hash << 5) - hash);
  }
  return HYMN_COLORS[Math.abs(hash) % HYMN_COLORS.length];
}

/** One slide, or a numbered group when the passage is split into chunks. */
export function buildScriptureSlides(content: string | string[], groupTitle = 'İncil'): Slide[] {
  const styles = () => ({ ...DEFAULT_STYLES, fontSize: 70, backgroundColor: '', textColor: '' });
  if (!Array.isArray(content)) return [createSlide('text', { content, scripture: true, styles: styles() })];
  const groupId = makeSlideId();
  return content.map((chunk, idx) =>
    createSlide('text', {
      content: chunk,
      scripture: true,
      group: { id: groupId, title: groupTitle, part: idx + 1, parts: content.length },
      styles: styles(),
    })
  );
}

export interface HymnSlideSource {
  title: string;
  lyrics: string;
  author?: string;
  showAuthorOnSlides?: boolean;
  chordPro?: string;
  key?: string;
}

/** Parts mode keeps the hymn on one slide; `partsMode === false` makes a slide per part. */
export function buildHymnSlides(hymn: HymnSlideSource, partsMode?: boolean): Slide[] {
  const split = splitHymnLyrics(hymn.lyrics);
  if (split.parts.length === 0) return [];
  // Chords travel with the slides for the stage display; null when they don't line up.
  const chordParts = hymn.chordPro ? splitChordProParts(hymn.chordPro, split.parts) : null;
  const chordsFor = (parts: string[]): Slide['chords'] =>
    chordParts ? { parts, key: hymn.key || undefined, transpose: 0 } : undefined;

  const groupId = makeSlideId();
  const color = getHymnColor(groupId);
  const group = (part: number): Slide['group'] => ({
    id: groupId,
    title: hymn.title,
    kind: 'hymn',
    author: hymn.showAuthorOnSlides ? hymn.author : undefined,
    part,
    parts: split.parts.length,
    color,
  });
  const styles = () => ({ ...DEFAULT_STYLES, fontSize: 82, backgroundColor: '', textColor: '' });

  if (partsMode === false) {
    return split.parts.map((part, idx) =>
      createSlide('text', {
        content: part,
        chords: chordParts ? chordsFor([chordParts[idx]]) : undefined,
        group: group(idx + 1),
        styles: styles(),
      })
    );
  }
  return [
    createSlide('text', {
      content: split.parts[0],
      partsMode: true,
      parts: split.parts,
      activePart: 0,
      chords: chordParts ? chordsFor(chordParts) : undefined,
      group: group(1),
      styles: styles(),
    }),
  ];
}

export function buildCountdownSlide(
  minutes: number,
  seconds: number,
  styles?: Partial<Slide['styles']>,
  options?: { paused?: boolean }
): Slide {
  const totalSeconds = minutes * 60 + seconds;
  return createSlide('countdown', {
    content: JSON.stringify({
      minutes,
      seconds,
      startTime: Date.now(),
      totalSeconds,
      // A paused countdown waits at full length until the operator resumes it.
      ...(options?.paused ? { paused: true, pausedRemaining: totalSeconds } : {}),
    }),
    styles: {
      ...DEFAULT_STYLES,
      fontSize: 120,
      backgroundColor: '#000000',
      textColor: '#ffffff',
      ...styles,
    },
  });
}
