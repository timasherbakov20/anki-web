import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_NOTE_TYPES,
  DEFAULT_SETTINGS,
  DEFAULT_SM2_PRESET,
  SCHEMA_VERSION,
  type CardState,
  type MetaDocument,
  type Note,
  type RevlogEntry,
} from '../schema';
import {
  buildSyncFilesMap,
  mergeCardStatesThreeWay,
  mergeNotesThreeWay,
  mergeRevlogEntries,
  parseSyncFilesMap,
  serializeDeckShards,
  threeWayMergeSnapshots,
} from './index';

function makeNote(overrides: Partial<Note> & Pick<Note, 'id' | 'fields'>): Note {
  return {
    deckId: 'd1',
    noteTypeId: 'nt-basic',
    fieldUpdatedAt: { Front: 100, Back: 100 },
    tags: ['en'],
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

function makeCard(overrides: Partial<CardState> & Pick<CardState, 'id' | 'noteId'>): CardState {
  return {
    deckId: 'd1',
    templateOrdinal: 0,
    state: 'review',
    newOrder: null,
    learningDueTs: null,
    reviewDueDay: 100,
    stepIndex: 0,
    intervalDays: 4,
    easeFactor: 2.5,
    reps: 2,
    lapses: 0,
    suspended: false,
    buriedUntilDay: null,
    scheduler: 'sm2',
    lastReviewTs: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeMeta(overrides?: Partial<MetaDocument>): MetaDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    collectionId: 'col-1',
    decks: [
      {
        id: 'd1',
        name: 'English',
        parentId: null,
        presetId: DEFAULT_SM2_PRESET.id,
        sortOrder: 0,
        createdAt: 100,
        updatedAt: 100,
      },
    ],
    noteTypes: DEFAULT_NOTE_TYPES,
    presets: [DEFAULT_SM2_PRESET],
    pinnedDeckIds: ['d1'],
    settings: DEFAULT_SETTINGS,
    updatedAt: 100,
    ...overrides,
  };
}

test('revlog union preserves every entry from both devices and sorts by timestamp', () => {
  const mkRev = (id: string, ts: number): RevlogEntry => ({
    id,
    cardId: 'c1',
    noteId: 'n1',
    deckId: 'd1',
    rating: 3,
    prevState: 'review',
    nextState: 'review',
    prevIntervalDays: 4,
    nextIntervalDays: 10,
    prevEaseFactor: 2.5,
    nextEaseFactor: 2.5,
    elapsedMs: 2500,
    studyDay: 20000,
    timestamp: ts,
    scheduler: 'sm2',
  });

  const merged = mergeRevlogEntries(
    [mkRev('r_local', 2000), mkRev('r_shared', 1000)],
    [mkRev('r_remote', 1500), mkRev('r_shared', 1000)],
  );

  assert.deepEqual(
    merged.entries.map((e) => e.id),
    ['r_shared', 'r_remote', 'r_local'],
  );
  assert.equal(merged.addedFromRemote, 1);
});

test('SRS dual-device offline review picks newer lastReviewTs and increments dualReviewedCount', () => {
  const base = [makeCard({ id: 'c1', noteId: 'n1', lastReviewTs: 1000, reps: 2, intervalDays: 4 })];
  const local = [makeCard({ id: 'c1', noteId: 'n1', lastReviewTs: 5000, reps: 3, intervalDays: 10, updatedAt: 5000 })];
  const remote = [makeCard({ id: 'c1', noteId: 'n1', lastReviewTs: 7000, reps: 3, intervalDays: 12, updatedAt: 7000 })];

  const out = mergeCardStatesThreeWay(base, local, remote, [], new Set(['n1']));
  assert.equal(out.dualReviewedCount, 1);
  assert.equal(out.cards[0].lastReviewTs, 7000);
  assert.equal(out.cards[0].intervalDays, 12);
});

test('notes merge cleanly when different fields edited on two devices, and merge tags 3-way', () => {
  const base = [
    makeNote({
      id: 'n1',
      fields: { Front: 'cat', Back: 'кот', Example: '' },
      fieldUpdatedAt: { Front: 100, Back: 100, Example: 100 },
      tags: ['animal', 'old'],
    }),
  ];
  const local = [
    makeNote({
      id: 'n1',
      fields: { Front: 'cat', Back: 'кошка, кот', Example: '' },
      fieldUpdatedAt: { Front: 100, Back: 200, Example: 100 },
      tags: ['animal', 'localTag'], // removed 'old', added 'localTag'
      updatedAt: 200,
    }),
  ];
  const remote = [
    makeNote({
      id: 'n1',
      fields: { Front: 'cat', Back: 'кот', Example: 'A black cat.' },
      fieldUpdatedAt: { Front: 100, Back: 100, Example: 300 },
      tags: ['animal', 'old', 'remoteTag'], // added 'remoteTag'
      updatedAt: 300,
    }),
  ];

  const out = mergeNotesThreeWay(base, local, remote, []);
  assert.equal(out.conflicts.length, 0);
  assert.equal(out.notes[0].fields.Back, 'кошка, кот');
  assert.equal(out.notes[0].fields.Example, 'A black cat.');
  assert.deepEqual(out.notes[0].tags.sort(), ['animal', 'localTag', 'remoteTag']);
});

test('notes create conflict when the same field is edited differently on both devices', () => {
  const base = [
    makeNote({ id: 'n1', fields: { Front: 'run', Back: 'бежать' }, fieldUpdatedAt: { Front: 100, Back: 100 } }),
  ];
  const local = [
    makeNote({ id: 'n1', fields: { Front: 'run', Back: 'бегать, управлять' }, fieldUpdatedAt: { Front: 100, Back: 200 }, updatedAt: 200 }),
  ];
  const remote = [
    makeNote({ id: 'n1', fields: { Front: 'run', Back: 'бежать, запускать' }, fieldUpdatedAt: { Front: 100, Back: 250 }, updatedAt: 250 }),
  ];

  const out = mergeNotesThreeWay(base, local, remote, []);
  assert.equal(out.conflicts.length, 1);
  assert.equal(out.conflicts[0].kind, 'note_field');
  assert.equal(out.conflicts[0].field, 'Back');
  assert.equal(out.conflicts[0].localValue, 'бегать, управлять');
  assert.equal(out.conflicts[0].remoteValue, 'бежать, запускать');
});

test('tombstones delete when deletedAt >= updatedAt, and create conflict when edited after delete', () => {
  const base = [
    makeNote({ id: 'n_del', fields: { Front: 'old', Back: 'старый' }, fieldUpdatedAt: { Front: 100, Back: 100 }, updatedAt: 100 }),
    makeNote({ id: 'n_edit', fields: { Front: 'alive', Back: 'живой' }, fieldUpdatedAt: { Front: 100, Back: 100 }, updatedAt: 100 }),
  ];
  const local = [
    makeNote({ id: 'n_edit', fields: { Front: 'alive', Back: 'обновлён' }, fieldUpdatedAt: { Front: 100, Back: 500 }, updatedAt: 500 }),
  ];
  const remote = [
    makeNote({ id: 'n_del', fields: { Front: 'old', Back: 'старый' }, fieldUpdatedAt: { Front: 100, Back: 100 }, updatedAt: 100 }),
  ];
  const tombstones = [
    { entity: 'note' as const, id: 'n_del', deletedAt: 200 },
    { entity: 'note' as const, id: 'n_edit', deletedAt: 300 },
  ];

  const out = mergeNotesThreeWay(base, local, remote, tombstones);
  assert.equal(out.notesDeleted, 1);
  assert.equal(out.notes.some((n) => n.id === 'n_del'), false);
  assert.equal(out.conflicts.length, 1);
  assert.equal(out.conflicts[0].kind, 'note_delete_vs_edit');
  assert.equal(out.conflicts[0].noteId, 'n_edit');
});

test('deck sharding splits into p000.json / p001.json when exceeding maxBytes and round-trips cleanly', () => {
  const notes: Note[] = Array.from({ length: 10 }, (_, idx) =>
    makeNote({
      id: `n_${idx}`,
      fields: { Front: `Word ${idx}`, Back: 'x'.repeat(200) },
    }),
  );

  const shards = serializeDeckShards('d1', notes, 1234, 800);
  assert.ok(shards.length > 1);
  assert.equal(shards[0].path, 'data/decks/d1/p000.json');
  assert.equal(shards[1].path, 'data/decks/d1/p001.json');

  const { files, metaWithShards } = buildSyncFilesMap(
    {
      meta: makeMeta(),
      notes,
      cards: [makeCard({ id: 'c1', noteId: 'n_0' })],
      revlog: [],
      tombstones: [],
    },
    800,
  );
  assert.ok((metaWithShards.shards?.d1?.length ?? 0) > 1);

  const parsed = parseSyncFilesMap(files);
  assert.equal(parsed.notes.length, 10);
  assert.equal(parsed.cards.length, 1);
});

test('threeWayMergeSnapshots merges meta pinnedDeckIds and preserves collectionId', () => {
  const base = {
    meta: makeMeta({ pinnedDeckIds: ['d1'] }),
    notes: [],
    cards: [],
    revlog: [],
    tombstones: [],
  };
  const local = {
    meta: makeMeta({
      pinnedDeckIds: ['d1', 'd2'],
      decks: [
        ...base.meta.decks,
        { id: 'd2', name: 'Local Deck', parentId: null, presetId: DEFAULT_SM2_PRESET.id, sortOrder: 1, createdAt: 200, updatedAt: 200 },
      ],
    }),
    notes: [],
    cards: [],
    revlog: [],
    tombstones: [],
  };
  const remote = {
    meta: makeMeta({
      pinnedDeckIds: ['d1', 'd3'],
      decks: [
        ...base.meta.decks,
        { id: 'd3', name: 'Remote Deck', parentId: null, presetId: DEFAULT_SM2_PRESET.id, sortOrder: 2, createdAt: 300, updatedAt: 300 },
      ],
    }),
    notes: [],
    cards: [],
    revlog: [],
    tombstones: [],
  };

  const result = threeWayMergeSnapshots(base, local, remote);
  assert.deepEqual(result.merged.meta.pinnedDeckIds.sort(), ['d1', 'd2', 'd3']);
  assert.equal(result.merged.meta.decks.length, 3);
  assert.equal(result.merged.meta.collectionId, 'col-1');
});

test('sharding handles 4500 notes cleanly and offloads large mediaIndex to data/media_index.json', () => {
  const manyNotes: Note[] = Array.from({ length: 4500 }, (_, i) =>
    makeNote({
      id: `n_${i}`,
      fields: {
        Front: `English word ${i}`,
        Back: `Перевод слова номер ${i}`,
      },
    }),
  );

  const mediaIndex: Record<string, { sha256: string; path: string; ext: string; mimeType: string; size: number; originalNames: string[]; createdAt: number }> = {};
  for (let i = 0; i < 65; i++) {
    const sha = i.toString(16).padStart(64, '0');
    mediaIndex[sha] = {
      sha256: sha,
      path: `media/${sha.slice(0, 2)}/${sha}.mp3`,
      ext: 'mp3',
      mimeType: 'audio/mpeg',
      size: 1024,
      originalNames: ['1', '2', '3', '4', '5', '6', '7'],
      createdAt: 1000,
    };
  }

  const startMs = Date.now();
  const { files, metaWithShards } = buildSyncFilesMap({
    meta: makeMeta({ mediaIndex }),
    notes: manyNotes,
    cards: [],
    revlog: [],
    tombstones: [],
  });
  const elapsedMs = Date.now() - startMs;

  assert.ok(elapsedMs < 3000, `sharding took too long: ${elapsedMs}ms`);
  assert.ok((metaWithShards.shards?.d1?.length ?? 0) >= 1);
  assert.ok('data/media_index.json' in files, 'expected mediaIndex to be offloaded');
  const fileMeta = JSON.parse(files['data/meta.json']) as MetaDocument;
  assert.equal(Object.keys(fileMeta.mediaIndex ?? {}).length, 0);

  const parsed = parseSyncFilesMap(files);
  assert.equal(parsed.notes.length, 4500);
  assert.equal(Object.keys(parsed.meta.mediaIndex ?? {}).length, 65);
  const sampleKey = (0).toString(16).padStart(64, '0');
  assert.equal(parsed.meta.mediaIndex?.[sampleKey]?.originalNames.length, 5);
});

