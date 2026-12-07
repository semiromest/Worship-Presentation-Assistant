import { useStore } from '../state/useStore';
import { bibleRepository } from '../bibleRepository';
import { describeQuickVerseError, resolveQuickVerse, type QuickVerseOutcome } from '../quickVerse';
import { loadLibraryHymns, readHymnAddPreferences } from '../hymnCache';
import { searchHymns } from '../quickSearchModel';
import { listSlideLibrary } from '../slideLibrary';
import { desktopCommandsBlocked } from '../desktopState';
import { playSfx } from '../sfx';
import type { Slide } from '../types';
import type { McpToolRequest, McpToolResult } from '../../shared/mcp';
import { applyAddition, planAddition } from './additionPlan';

// Runs MCP tool calls in the control window, which owns the presentation, the hymn
// library and the Bible. There is deliberately no way to go live, control outputs,
// or edit or delete existing slides from here.

const PREVIEW_LENGTH = 120;

const preview = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH)}…` : line;
};

const whole = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;

const queryOf = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 200) : '');

/** Why slides can't be added right now, or null. Checked again right before the change. */
function addBlockedReason(): string | null {
  const state = useStore.getState();
  if (state.isProjectorWindowOpen || Object.values(state.outputAssignments).some((output) => output.isOpen)) {
    return 'An output (projector, screen or NDI) is open. Slides can only be added while every output is closed.';
  }
  if (state.editorDirty) return 'The slide editor has unsaved changes. Ask the user to apply or discard them in the app.';
  if (desktopCommandsBlocked()) return 'A dialog is open in the app. Ask the user to close it first.';
  return null;
}

function describeScriptureError(outcome: Extract<QuickVerseOutcome, { ok: false }>): string {
  const bible = bibleRepository.currentBible;
  if (outcome.error === 'no-bible' || !bible) {
    return 'No Bible is selected in the app. Ask the user to choose one on the Bible page.';
  }
  const reason = describeQuickVerseError(outcome.error) + (outcome.numbers ? ` (${outcome.numbers})` : '');
  if (outcome.error === 'not-found') {
    return `${reason} in "${bible.name}". Its book names are: ${bible.books.map((book) => book.name).join(', ')}`;
  }
  if (outcome.error === 'invalid') {
    return `${reason}. Use one chapter and one verse range per item, e.g. "${bible.books[0]?.name ?? 'John'} 3:1-5"`;
  }
  return `${reason} in "${bible.name}"`;
}

const slideTitle = (slide: Slide) =>
  slide.group ? `${slide.group.title} (${slide.group.part}/${slide.group.parts})` : undefined;

function getPresentation(args: Record<string, unknown>): McpToolResult {
  const { presentation } = useStore.getState();
  const total = presentation.slides.length;
  const offset = whole(args.offset, 0, 0, total);
  const limit = whole(args.limit, 100, 1, 200);
  const blocked = addBlockedReason();
  return {
    ok: true,
    data: {
      name: presentation.name,
      total_slides: total,
      can_add_slides: !blocked,
      ...(blocked ? { blocked_reason: blocked } : {}),
      // Operator notes are private and are never included.
      slides: presentation.slides.slice(offset, offset + limit).map((slide, index) => ({
        number: offset + index + 1,
        id: slide.id,
        type: slide.type,
        title: slideTitle(slide),
        section: slide.section?.title || undefined,
        text: slide.type === 'countdown' ? undefined : preview(slide.content) || undefined,
      })),
      ...(offset + limit < total ? { next_offset: offset + limit } : {}),
    },
  };
}

function searchSongs(args: Record<string, unknown>): McpToolResult {
  const query = queryOf(args.query);
  if (!query) return { ok: false, error: '"query" is required' };
  const hymns = loadLibraryHymns();
  return {
    ok: true,
    data: {
      library_size: hymns.length,
      songs: searchHymns(hymns, query, whole(args.limit, 10, 1, 25)).map((hymn) => ({
        song_id: hymn.id,
        title: hymn.title,
        author: hymn.author || undefined,
        first_words: preview(hymn.lyrics),
      })),
    },
  };
}

async function getScripture(args: Record<string, unknown>): Promise<McpToolResult> {
  const reference = queryOf(args.reference);
  if (!reference) return { ok: false, error: '"reference" is required' };
  await bibleRepository.restore();
  const outcome = resolveQuickVerse(reference);
  if (!outcome.ok) return { ok: false, error: describeScriptureError(outcome) };
  return {
    ok: true,
    data: {
      translation: bibleRepository.currentBible?.name,
      reference: outcome.result.resolvedReference,
      slides: outcome.result.slides,
    },
  };
}

async function listTemplates(): Promise<McpToolResult> {
  const templates = await listSlideLibrary('templates');
  return {
    ok: true,
    data: {
      templates: templates.map((entry) => {
        const slides = entry.slides ?? [entry.slide];
        return {
          template_id: entry.id,
          name: entry.name,
          slide_count: slides.length,
          first_text: slides[0].type === 'countdown' ? undefined : preview(slides[0].content) || undefined,
        };
      }),
    },
  };
}

async function addToPresentation({ args, deadline }: McpToolRequest): Promise<McpToolResult> {
  const blocked = addBlockedReason();
  if (blocked) return { ok: false, error: blocked };
  const types = new Set<unknown>(
    Array.isArray(args.items) ? args.items.map((item: { type?: unknown } | null) => item?.type) : []
  );
  // Load first: from the plan to the change nothing may wait, so the deck can't change in between.
  const templates = types.has('template') ? await listSlideLibrary('templates') : [];
  if (types.has('scripture')) await bibleRepository.restore();

  const state = useStore.getState();
  const plan = planAddition(args, state.presentation, {
    hymns: types.has('song') ? loadLibraryHymns() : [],
    templates,
    hymnPreferences: readHymnAddPreferences(),
    resolveScripture: resolveQuickVerse,
    describeScriptureError,
  });
  if (!plan.ok) return { ok: false, error: `Nothing was added.\n${plan.errors.join('\n')}` };

  const blockedNow = addBlockedReason();
  if (blockedNow) return { ok: false, error: blockedNow };
  // The client has already been told this call timed out; adding now would invite duplicates.
  if (Date.now() >= deadline) return { ok: false, error: 'The request timed out. Nothing was added.' };

  const next = applyAddition(state.presentation, plan.items);
  state.dispatchUndo({ type: 'SET', payload: next });

  const firstId = plan.items[0].slides[0].id;
  const numbers = new Map(next.slides.map((slide, index) => [slide.id, index + 1]));
  state.selectSlides({ activeId: firstId, ids: new Set([firstId]), anchorIndex: (numbers.get(firstId) ?? 1) - 1 });
  state.setActiveTab('slides');
  playSfx('success');
  return {
    ok: true,
    data: {
      added: plan.items.map((item) => ({
        type: item.type,
        label: item.label,
        slides: item.slides.map((slide) => ({ id: slide.id, number: numbers.get(slide.id) })),
      })),
      total_slides: next.slides.length,
      undo: 'One undo (Ctrl+Z) in the app removes everything this call added.',
    },
  };
}

async function runMcpTool(request: McpToolRequest): Promise<McpToolResult> {
  switch (request.tool) {
    case 'get_presentation':
      return getPresentation(request.args);
    case 'search_songs':
      return searchSongs(request.args);
    case 'get_scripture':
      return getScripture(request.args);
    case 'list_templates':
      return listTemplates();
    case 'add_to_presentation':
      return addToPresentation(request);
    default:
      return { ok: false, error: 'Unknown tool' };
  }
}

/** Answers tool calls from the main process. Returns the unsubscribe function. */
export function connectMcpTools(): () => void {
  const api = window.electronAPI;
  if (!api?.onMcpRequest || !api.respondMcp) return () => {};
  return api.onMcpRequest((request) => {
    void runMcpTool(request)
      .catch((error: unknown): McpToolResult => {
        console.error('[mcp] tool failed:', error);
        return { ok: false, error: 'The app could not complete this request. Check get_presentation before trying again.' };
      })
      .then((result) => api.respondMcp?.(request.id, result));
  });
}
