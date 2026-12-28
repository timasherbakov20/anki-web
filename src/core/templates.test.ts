import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_NOTE_TYPES, type Note } from './schema';
import {
  expectedCardOrdinals,
  extractAudioRefs,
  extractClozeOrdinals,
  renderCardContent,
} from './templates';

const clozeType = DEFAULT_NOTE_TYPES.find((t) => t.kind === 'cloze')!;
const reversedType = DEFAULT_NOTE_TYPES.find((t) => t.kind === 'basic_reversed')!;

test('extractClozeOrdinals finds unique sorted zero-based ordinals', () => {
  const text = 'Вода состоит из {{c2::кислорода}} и {{c1::водорода::элемент}} ({{c1::H2}}).';
  assert.deepEqual(extractClozeOrdinals(text), [0, 1]);
});

test('renderCardContent hides only active cloze on front and reveals it on back', () => {
  const note: Note = {
    id: 'n1',
    deckId: 'd1',
    noteTypeId: clozeType.id,
    fields: {
      Text: 'Алгоритм {{c1::SM-2::название}} использует {{c2::ease factor}}.',
      Extra: 'Создан Пётр Возняк [sound:sm2.mp3]',
    },
    fieldUpdatedAt: { Text: 1, Extra: 1 },
    tags: ['srs'],
    createdAt: 1,
    updatedAt: 1,
  };

  assert.deepEqual(expectedCardOrdinals(note, clozeType), [0, 1]);

  const card0 = renderCardContent(note, clozeType, 0);
  assert.match(card0.frontHtml, /\[название\]/);
  assert.match(card0.frontHtml, /ease factor/);
  assert.match(card0.backHtml, /<mark class="cloze-reveal">SM-2<\/mark>/);
  assert.deepEqual(card0.audioBack, ['sm2.mp3']);
});

test('basic_reversed generates two cards and extracts audio refs', () => {
  const note: Note = {
    id: 'n2',
    deckId: 'd1',
    noteTypeId: reversedType.id,
    fields: {
      Front: 'ubiquitous [sound:ubiquitous.mp3]',
      Back: 'вездесущий',
      Example: 'Smartphones are ubiquitous.',
      Note: '',
    },
    fieldUpdatedAt: { Front: 1, Back: 1 },
    tags: ['en'],
    createdAt: 1,
    updatedAt: 1,
  };

  assert.deepEqual(expectedCardOrdinals(note, reversedType), [0, 1]);
  assert.deepEqual(extractAudioRefs(note.fields.Front), ['ubiquitous.mp3']);

  const forward = renderCardContent(note, reversedType, 0);
  assert.equal(forward.frontHtml, 'ubiquitous');
  assert.equal(forward.backHtml, 'вездесущий');
  assert.equal(forward.isReversed, false);

  const backward = renderCardContent(note, reversedType, 1);
  assert.equal(backward.frontHtml, 'вездесущий');
  assert.equal(backward.backHtml, 'ubiquitous');
  assert.equal(backward.isReversed, true);
});

test('templates support {{#Field}}, {{^Field}}, {{FrontSide}}, modifiers, and strip dangling tags', () => {
  const customType = {
    id: 'nt-custom-adv',
    name: 'Advanced',
    kind: 'basic' as const,
    fields: ['Word', 'Hint', 'Note', 'Reading'],
    templates: [
      {
        ordinal: 0,
        name: 'Card 1',
        front:
          '{{Word}}{{#Hint}} ({{hint:Hint}}){{/Hint}}{{^Note}} [без заметки]{{/Note}} {{unknown:Missing}} {{AlsoMissing}}',
        back:
          '{{FrontSide}}<hr>{{text:Word}} · {{type:Word}} · {{furigana:Reading}} · {{kanji:Reading}} · {{kana:Reading}}',
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };

  const note: Note = {
    id: 'n3',
    deckId: 'd1',
    noteTypeId: customType.id,
    fields: {
      Word: '<b>猫</b>',
      Hint: 'домашний питомец',
      Note: '',
      Reading: '日本[にほん]',
    },
    fieldUpdatedAt: { Word: 1, Hint: 1, Note: 1, Reading: 1 },
    tags: [],
    createdAt: 1,
    updatedAt: 1,
  };

  const rendered = renderCardContent(note, customType, 0);
  assert.ok(rendered.frontHtml.includes('<b>猫</b>'));
  assert.ok(rendered.frontHtml.includes('домашний питомец'));
  assert.ok(rendered.frontHtml.includes('[без заметки]'));
  assert.ok(!rendered.frontHtml.includes('{{'));
  assert.ok(!rendered.frontHtml.includes('}}'));

  assert.ok(rendered.backHtml.includes('<ruby>日本<rt>にほん</rt></ruby>'));
  assert.ok(rendered.backHtml.includes('· 日本 ·'));
  assert.ok(rendered.backHtml.includes('· にほん'));
  assert.ok(!rendered.backHtml.includes('{{FrontSide}}'));
  assert.ok(!rendered.backHtml.includes('{{'));
});

