import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_NOTE_TYPES } from '../schema';
import {
  buildLibraryInstallBatch,
  buildLibraryNoteGuid,
  compareVersions,
  computeSubscriptionUpdate,
  parseLibraryCatalog,
  parseLibraryDeckDocument,
  validateLibraryUrl,
} from './library';

test('validateLibraryUrl allows relative and https URLs, blocks unsafe schemes', () => {
  assert.deepEqual(validateLibraryUrl('./library/index.json'), {
    ok: true,
    url: './library/index.json',
  });
  assert.equal(validateLibraryUrl('https://example.github.io/decks/index.json').ok, true);
  assert.equal(validateLibraryUrl('http://insecure.example.com/index.json').ok, false);
  assert.equal(validateLibraryUrl('javascript:alert(1)').ok, false);
  assert.equal(validateLibraryUrl('data:application/json,{}').ok, false);
  assert.equal(validateLibraryUrl('//evil.example.com/index.json').ok, false);
  assert.equal(validateLibraryUrl('../secret.json').ok, false);
});

test('compareVersions compares semver strings accurately', () => {
  assert.ok(compareVersions('1.1.0', '1.0.9') > 0);
  assert.ok(compareVersions('2.0.0', '1.99.99') > 0);
  assert.equal(compareVersions('1.0.0', 'v1.0.0'), 0);
  assert.ok(compareVersions('1.0.0', '1.0.1') < 0);
});

test('parseLibraryCatalog validates schema v1 catalog and rejects invalid versions', () => {
  const catalog = parseLibraryCatalog({
    schemaVersion: 1,
    libraryId: 'demo-lib',
    title: 'Демо каталог',
    decks: [
      {
        id: 'd1',
        title: 'Тестовая колода',
        description: 'Описание',
        version: '1.0.0',
        cardCount: 5,
        noteCount: 5,
        hasAudio: false,
        deckUrl: './decks/d1.json',
      },
    ],
  });
  assert.equal(catalog.decks.length, 1);
  assert.equal(catalog.decks[0].id, 'd1');

  assert.throws(() => parseLibraryCatalog({ schemaVersion: 2, libraryId: 'x', decks: [] }));
  assert.throws(() =>
    parseLibraryCatalog({
      schemaVersion: 1,
      libraryId: 'x',
      decks: [{ id: 'd1', title: 'Bad', deckUrl: 'javascript:void(0)' }],
    }),
  );
});

test('buildLibraryInstallBatch creates independent copy vs tracked subscription', () => {
  const doc = parseLibraryDeckDocument({
    schemaVersion: 1,
    libraryId: 'karta-demo',
    deckId: 'en-travel',
    version: '1.0.0',
    title: 'Английский для путешествий',
    notes: [
      {
        remoteId: 'n1',
        noteTypeId: 'nt-basic',
        fields: { Front: 'Boarding pass', Back: 'Посадочный талон' },
        tags: ['аэропорт'],
      },
      {
        remoteId: 'n2',
        noteTypeId: 'nt-basic-reversed',
        fields: { Front: 'Gate', Back: 'Выход на посадку' },
      },
    ],
  });

  let seq = 0;
  const idGen = (prefix: string) => `${prefix}_${++seq}`;

  const copyBatch = buildLibraryInstallBatch({
    doc,
    libraryUrl: './library/index.json',
    mode: 'copy',
    existingNoteTypes: DEFAULT_NOTE_TYPES,
    presetId: 'preset-default',
    startingEase: 2.5,
    sortOrder: 0,
    existingMaxNewOrder: 0,
    nowMs: 1000,
    idGen,
  });

  assert.equal(copyBatch.deck.source, undefined);
  assert.equal(copyBatch.notes[0].guid, undefined);
  assert.equal(copyBatch.cards.length, 3); // 1 basic + 2 reversed

  const subBatch = buildLibraryInstallBatch({
    doc,
    libraryUrl: './library/index.json',
    mode: 'subscribe',
    existingNoteTypes: DEFAULT_NOTE_TYPES,
    presetId: 'preset-default',
    startingEase: 2.5,
    sortOrder: 1,
    existingMaxNewOrder: 10,
    nowMs: 2000,
    idGen,
  });

  assert.equal(subBatch.deck.source?.remoteVersion, '1.0.0');
  assert.equal(subBatch.notes[0].guid, buildLibraryNoteGuid('karta-demo', 'en-travel', 'n1'));
  assert.equal(subBatch.cards[0].newOrder, 11);
});

test('computeSubscriptionUpdate updates content and adds new notes without touching CardState', () => {
  const v1 = parseLibraryDeckDocument({
    schemaVersion: 1,
    libraryId: 'karta-demo',
    deckId: 'en-travel',
    version: '1.0.0',
    title: 'Английский для путешествий',
    notes: [
      {
        remoteId: 'n1',
        noteTypeId: 'nt-basic',
        fields: { Front: 'Boarding pas', Back: 'Посадочный талон' },
        tags: ['аэропорт'],
      },
      {
        remoteId: 'n2',
        noteTypeId: 'nt-basic',
        fields: { Front: 'Check-in', Back: 'Регистрация' },
      },
    ],
  });

  let seq = 0;
  const idGen = (prefix: string) => `${prefix}_${++seq}`;
  const installed = buildLibraryInstallBatch({
    doc: v1,
    libraryUrl: './library/index.json',
    mode: 'subscribe',
    existingNoteTypes: DEFAULT_NOTE_TYPES,
    presetId: 'preset-default',
    startingEase: 2.5,
    sortOrder: 0,
    existingMaxNewOrder: 0,
    nowMs: 1000,
    idGen,
  });

  // Имитируем, что пользователь уже прошёл первую карточку
  const studiedCard = {
    ...installed.cards[0],
    state: 'review' as const,
    intervalDays: 14,
    easeFactor: 2.65,
    reps: 5,
    lastReviewTs: 5000,
  };
  const currentCards = [studiedCard, installed.cards[1]];

  const v2 = parseLibraryDeckDocument({
    schemaVersion: 1,
    libraryId: 'karta-demo',
    deckId: 'en-travel',
    version: '1.1.0',
    title: 'Английский для путешествий',
    notes: [
      {
        remoteId: 'n1',
        noteTypeId: 'nt-basic',
        fields: { Front: 'Boarding pass', Back: 'Посадочный талон' }, // исправлена опечатка
        tags: ['аэропорт', 'полёт'],
      },
      {
        remoteId: 'n2',
        noteTypeId: 'nt-basic',
        fields: { Front: 'Check-in', Back: 'Регистрация' }, // без изменений
      },
      {
        remoteId: 'n3',
        noteTypeId: 'nt-basic',
        fields: { Front: 'Customs', Back: 'Таможня' }, // новая заметка
      },
    ],
  });

  const diff = computeSubscriptionUpdate({
    deck: installed.deck,
    doc: v2,
    existingNotes: installed.notes,
    existingCards: currentCards,
    existingNoteTypes: DEFAULT_NOTE_TYPES,
    startingEase: 2.5,
    existingMaxNewOrder: 2,
    nowMs: 9000,
    idGen,
  });

  assert.equal(diff.updatedDeck.source?.remoteVersion, '1.1.0');
  assert.equal(diff.updatedCount, 1);
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.notesToUpdate[0].fields.Front, 'Boarding pass');
  assert.deepEqual(diff.notesToUpdate[0].tags, ['аэропорт', 'полёт']);
  assert.equal(diff.newNotes[0].fields.Front, 'Customs');
  assert.equal(diff.newCards.length, 1);
  assert.equal(diff.newCards[0].state, 'new');

  // Существующий прогресс первой карточки не затронут!
  assert.equal(studiedCard.intervalDays, 14);
  assert.equal(studiedCard.reps, 5);
  assert.equal(diff.newCards.some((c) => c.id === studiedCard.id), false);
});
