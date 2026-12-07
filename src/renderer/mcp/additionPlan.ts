import type { Presentation, Slide } from '../types';
import type { Hymn } from '../hymnImport';
import type { QuickVerseOutcome } from '../quickVerse';
import { instantiateTemplate, type SlideLibraryEntry } from '../slideLibrary';
import { buildCountdownSlide, buildHymnSlides, buildScriptureSlides, createSlide } from '../slideBuilders';
import { DEFAULT_STYLES } from '../defaultSlideStyles';
import { MCP_MAX_ITEMS } from '../../shared/mcp';

// Plans an add_to_presentation call. Every item is checked and built before the
// presentation is touched, so a call either adds everything or nothing.
// Error texts are read by the AI model, not shown in the app; they stay in English.

const MAX_NEW_SLIDES = 500;
const MAX_TEXT = 5_000;
const MAX_LYRICS = 20_000;
const MAX_SHORT = 200;
const MAX_COUNTDOWN_SECONDS = 99 * 60 + 59;

const COMMON_FIELDS = ['type', 'position', 'after_slide_id'];
const ITEM_FIELDS: Record<string, readonly string[]> = {
  template: ['template_id'],
  scripture: ['reference'],
  song: ['song_id'],
  lyrics: ['title', 'lyrics'],
  text: ['text'],
  countdown: ['minutes', 'seconds'],
};
const TYPE_ERROR = `"type" must be one of: ${Object.keys(ITEM_FIELDS).join(', ')}`;

export interface AdditionSources {
  hymns: Hymn[];
  templates: SlideLibraryEntry[];
  hymnPreferences: { partsMode: boolean; showAuthor: boolean };
  resolveScripture: (reference: string) => QuickVerseOutcome;
  describeScriptureError: (outcome: Extract<QuickVerseOutcome, { ok: false }>) => string;
}

type Target = { at: 'start' | 'end' } | { at: 'after'; slideId: string };

export interface PlannedItem {
  type: string;
  label: string;
  target: Target;
  slides: Slide[];
}

export type AdditionPlan = { ok: true; items: PlannedItem[] } | { ok: false; errors: string[] };

class ItemError extends Error {}

function readText(item: Record<string, unknown>, key: string, max: number): string {
  const value = item[key];
  if (typeof value !== 'string' || !value.trim()) throw new ItemError(`"${key}" is required`);
  if (value.length > max) throw new ItemError(`"${key}" is longer than ${max} characters`);
  return value.trim();
}

function readWhole(item: Record<string, unknown>, key: string): number {
  const value = item[key] ?? 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new ItemError(`"${key}" must be a whole number of 0 or more`);
  }
  return value;
}

function readTarget(item: Record<string, unknown>, deckIds: ReadonlySet<string>): Target {
  const position = item.position ?? (item.after_slide_id === undefined ? 'end' : 'after_slide');
  if (position === 'after_slide') {
    const slideId = readText(item, 'after_slide_id', MAX_SHORT);
    if (!deckIds.has(slideId)) throw new ItemError(`no slide has the id "${slideId}"; call get_presentation for current ids`);
    return { at: 'after', slideId };
  }
  if (position !== 'start' && position !== 'end') {
    throw new ItemError('"position" must be "start", "end" or "after_slide"');
  }
  if (item.after_slide_id !== undefined) throw new ItemError('"after_slide_id" only works with position "after_slide"');
  return { at: position };
}

function buildItem(type: string, item: Record<string, unknown>, sources: AdditionSources): { label: string; slides: Slide[] } {
  switch (type) {
    case 'template': {
      const id = readText(item, 'template_id', MAX_SHORT);
      const entry = sources.templates.find((template) => template.id === id);
      if (!entry) throw new ItemError(`no saved template has the id "${id}"; call list_templates`);
      return { label: entry.name, slides: instantiateTemplate(entry.slides ?? [entry.slide]) };
    }
    case 'scripture': {
      const outcome = sources.resolveScripture(readText(item, 'reference', MAX_SHORT));
      if (!outcome.ok) throw new ItemError(sources.describeScriptureError(outcome));
      const { slides, groupTitle, resolvedReference } = outcome.result;
      return { label: resolvedReference, slides: buildScriptureSlides(slides.length === 1 ? slides[0] : slides, groupTitle) };
    }
    case 'song': {
      const id = readText(item, 'song_id', MAX_SHORT);
      const matches = sources.hymns.filter((hymn) => hymn.id === id);
      if (matches.length === 0) throw new ItemError(`no song in the library has the id "${id}"; call search_songs`);
      if (matches.length > 1) throw new ItemError(`several songs share the id "${id}"; ask the user to add it in the app`);
      const [hymn] = matches;
      const { partsMode, showAuthor } = sources.hymnPreferences;
      return { label: hymn.title, slides: buildHymnSlides({ ...hymn, showAuthorOnSlides: showAuthor }, partsMode) };
    }
    case 'lyrics': {
      const title = readText(item, 'title', MAX_SHORT);
      const lyrics = readText(item, 'lyrics', MAX_LYRICS);
      return { label: title, slides: buildHymnSlides({ title, lyrics }, sources.hymnPreferences.partsMode) };
    }
    case 'text': {
      const content = readText(item, 'text', MAX_TEXT);
      return {
        label: content.split('\n')[0].slice(0, 60),
        slides: [createSlide('text', { content, styles: { ...DEFAULT_STYLES, backgroundColor: '', textColor: '' } })],
      };
    }
    case 'countdown': {
      const total = readWhole(item, 'minutes') * 60 + readWhole(item, 'seconds');
      if (total < 1 || total > MAX_COUNTDOWN_SECONDS) throw new ItemError('a countdown must be between 0:01 and 99:59');
      const minutes = Math.floor(total / 60);
      const seconds = total % 60;
      return {
        label: `${minutes}:${String(seconds).padStart(2, '0')} (paused)`,
        // Always paused: the service starts long after the slides are prepared.
        slides: [buildCountdownSlide(minutes, seconds, undefined, { paused: true })],
      };
    }
    default:
      throw new ItemError(TYPE_ERROR);
  }
}

export function planAddition(args: Record<string, unknown>, deck: Presentation, sources: AdditionSources): AdditionPlan {
  const items = args.items;
  if (!Array.isArray(items) || items.length === 0) return { ok: false, errors: ['"items" must list at least one item'] };
  if (items.length > MCP_MAX_ITEMS) return { ok: false, errors: [`"items" can list at most ${MCP_MAX_ITEMS} items`] };

  const deckIds = new Set(deck.slides.map((slide) => slide.id));
  const planned: PlannedItem[] = [];
  const errors: string[] = [];
  items.forEach((raw: unknown, index) => {
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ItemError('must be an object');
      const item = raw as Record<string, unknown>;
      const type = item.type;
      if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(ITEM_FIELDS, type)) throw new ItemError(TYPE_ERROR);
      // A misspelled field would otherwise be ignored and put the slides in the wrong place.
      const unknown = Object.keys(item).filter((key) => !COMMON_FIELDS.includes(key) && !ITEM_FIELDS[type].includes(key));
      if (unknown.length) throw new ItemError(`unknown field for "${type}": ${unknown.slice(0, 5).join(', ')}`);
      const target = readTarget(item, deckIds);
      const built = buildItem(type, item, sources);
      if (!built.slides.length) throw new ItemError('has no text to put on a slide');
      planned.push({ type, target, ...built });
    } catch (error) {
      if (!(error instanceof ItemError)) throw error;
      errors.push(`items[${index}]: ${error.message}`);
    }
  });
  if (errors.length) return { ok: false, errors };
  if (planned.reduce((count, item) => count + item.slides.length, 0) > MAX_NEW_SLIDES) {
    return { ok: false, errors: [`one call can add at most ${MAX_NEW_SLIDES} slides`] };
  }
  return { ok: true, items: planned };
}

/** Returns a new deck. Items with the same target keep the order they were listed in. */
export function applyAddition(deck: Presentation, items: PlannedItem[]): Presentation {
  const collect = (matches: (target: Target) => boolean) =>
    items.filter((item) => matches(item.target)).flatMap((item) => item.slides);
  // Slides placed inside a section join it; otherwise the insertion would split the section in two.
  const inSection = (slides: Slide[], sectionId: string | undefined): Slide[] => slides.map((slide) => ({ ...slide, sectionId }));

  const slides = inSection(
    collect((target) => target.at === 'start'),
    deck.slides[0]?.sectionId
  );
  for (const slide of deck.slides) {
    slides.push(slide);
    const after = collect((target) => target.at === 'after' && target.slideId === slide.id);
    slides.push(...inSection(after, slide.sectionId));
  }
  slides.push(...collect((target) => target.at === 'end'));
  return { ...deck, slides };
}
