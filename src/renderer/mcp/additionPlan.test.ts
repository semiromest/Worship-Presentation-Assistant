import { before as beforeAll, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Presentation, Slide } from '../types';
import { undoReducer } from '../state/undoReducer';
import { normalizeSections } from '../../shared/sectionModel';
import type { AdditionSources } from './additionPlan';

let planAddition: typeof import('./additionPlan').planAddition;
let applyAddition: typeof import('./additionPlan').applyAddition;

beforeAll(async () => {
  // Slide helpers read the window location and saved settings when they load.
  const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  Object.assign(globalThis, { window: { location: { search: '' }, localStorage: storage }, localStorage: storage });
  ({ planAddition, applyAddition } = await import('./additionPlan'));
});

const text = (id: string, sectionId?: string): Slide => ({ id, type: 'text', content: id, sectionId });

const deck = (): Presentation =>
  normalizeSections({
    name: 'Sunday',
    sections: [
      { id: 'open', title: 'Opening' },
      { id: 'close', title: 'Closing' },
    ],
    slides: [text('a', 'open'), text('b', 'open'), text('c', 'close')],
  });

const sources: AdditionSources = {
  hymns: [{ id: 'h1', title: 'Umudumu Rabbe', lyrics: 'Birinci kıta\nikinci satır\n\nİkinci kıta\nson satır' }],
  templates: [{ id: 't1', name: 'Başlangıç', createdAt: 1, slide: text('t-a'), slides: [text('t-a'), text('t-b')] }],
  hymnPreferences: { partsMode: true, showAuthor: false },
  resolveScripture: (reference) =>
    reference === 'Romalılar 3:1-5'
      ? {
          ok: true,
          result: {
            slides: ['Romalılar 3:1–3\n\n1. …', 'Romalılar 3:4–5\n\n4. …'],
            groupTitle: 'Romalılar 3',
            requestedReference: reference,
            resolvedReference: 'Romalılar 3:1–5',
            expanded: false,
          },
        }
      : { ok: false, error: 'not-found' },
  describeScriptureError: () => 'Reference not found',
};

const request = {
  items: [
    { type: 'template', template_id: 't1', position: 'start' },
    { type: 'scripture', reference: 'Romalılar 3:1-5' },
    { type: 'song', song_id: 'h1' },
    { type: 'countdown', minutes: 5, position: 'end' },
  ],
};

function plan(args: Record<string, unknown>, target = deck()) {
  const result = planAddition(args, target, sources);
  assert.ok(result.ok, result.ok ? '' : result.errors.join('\n'));
  return result.items;
}

function errorsOf(args: Record<string, unknown>): string {
  const result = planAddition(args, deck(), sources);
  assert.equal(result.ok, false);
  return result.ok ? '' : result.errors.join('\n');
}

test('a whole service is added in order, and one undo removes all of it', () => {
  const before = deck();
  const next = normalizeSections(applyAddition(before, plan(request, before)));

  assert.deepEqual(
    next.slides.map((slide) => slide.group?.title ?? (slide.type === 'countdown' ? 'countdown' : slide.content)),
    ['t-a', 't-b', 'a', 'b', 'c', 'Romalılar 3', 'Romalılar 3', 'Umudumu Rabbe', 'countdown']
  );
  assert.equal(new Set(next.slides.map((slide) => slide.id)).size, next.slides.length, 'every slide id is unique');
  assert.equal(next.slides[5].scripture, true);

  const state = undoReducer({ past: [], present: before, future: [] }, { type: 'SET', payload: next });
  assert.equal(state.past.length, 1);
  assert.deepEqual(undoReducer(state, { type: 'UNDO' }).present.slides, before.slides);
});

test('a countdown waits paused at its full length', () => {
  const [item] = plan({ items: [{ type: 'countdown', minutes: 5 }] });
  const content = JSON.parse(item.slides[0].content);
  assert.equal(content.totalSeconds, 300);
  assert.equal(content.paused, true);
  assert.equal(content.pausedRemaining, 300);
});

test('slides placed at the start or inside a section do not split it', () => {
  const before = deck();
  const items = plan(
    {
      items: [
        { type: 'text', text: 'first', position: 'start' },
        { type: 'text', text: 'one', after_slide_id: 'a' },
        { type: 'text', text: 'two', position: 'after_slide', after_slide_id: 'a' },
      ],
    },
    before
  );
  const next = normalizeSections(applyAddition(before, items));
  assert.deepEqual(next.slides.map((slide) => slide.content), ['first', 'a', 'one', 'two', 'b', 'c']);
  assert.deepEqual(next.sections?.map((section) => section.title), ['Opening', 'Closing']);
});

test('existing slides are left exactly as they were', () => {
  const before = deck();
  const next = applyAddition(before, plan(request, before));
  for (const slide of before.slides) assert.equal(next.slides.find((other) => other.id === slide.id), slide);
});

test('one bad item rejects the whole call and every problem is reported', () => {
  const errors = errorsOf({
    items: [
      { type: 'song', song_id: 'h1' },
      { type: 'song', song_id: 'missing' },
      { type: 'scripture', reference: 'Nowhere 1:1' },
      { type: 'template', template_id: 'missing' },
    ],
  });
  assert.doesNotMatch(errors, /items\[0\]/);
  assert.match(errors, /items\[1\].*search_songs/);
  assert.match(errors, /items\[2\].*Reference not found/);
  assert.match(errors, /items\[3\].*list_templates/);
});

test('invalid input is refused instead of guessed', () => {
  const cases: Array<[unknown, RegExp]> = [
    [null, /must be an object/],
    [{ type: 'video' }, /"type" must be one of/],
    [{ type: 'constructor' }, /"type" must be one of/],
    [{ type: 'text', text: '  ' }, /"text" is required/],
    [{ type: 'text', text: 'x'.repeat(5001) }, /longer than/],
    [{ type: 'text', text: 'x', position: 'top' }, /"position" must be/],
    [{ type: 'text', text: 'x', position: 'start', after_slide_id: 'a' }, /only works with/],
    [{ type: 'text', text: 'x', after_slide_id: 'gone' }, /no slide has the id/],
    [{ type: 'text', text: 'x', after: 'a' }, /unknown field/],
    [{ type: 'scripture', reference: 'Romalılar 3:1-5', text: 'made up verse' }, /unknown field/],
    [{ type: 'countdown' }, /between 0:01 and 99:59/],
    [{ type: 'countdown', minutes: 1.5 }, /whole number/],
    [{ type: 'countdown', minutes: 100 }, /between 0:01 and 99:59/],
  ];
  for (const [item, expected] of cases) assert.match(errorsOf({ items: [item] }), expected);
  assert.match(errorsOf({}), /at least one item/);
  assert.match(errorsOf({ items: Array.from({ length: 51 }, () => ({ type: 'text', text: 'x' })) }), /at most 50/);
});
