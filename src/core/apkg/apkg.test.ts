import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDecksFromAnki,
  buildMediaLookupKeys,
  buildMediaRepoPath,
  chooseCollectionEntry,
  computeDeterministicGuid,
  convertAnkiCardToState,
  convertAnkiNotetype,
  convertNotesBatch,
  extractAllMediaTokens,
  extractImgSrcTokens,
  extractSoundTokens,
  hasZstdMagic,
  isValidWasmMagic,
  mergeMediaOriginalNames,
  parseAnkiMediaProtobuf,
  parseAnkiTemplateConfigProtobuf,
  rewriteMediaTokens,
  sanitizeApkgHtmlForDarkMode,
  splitAnkiFields,
} from './index';
import { renderCardContent } from '../templates';

function encodeVarint(value: number): number[] {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return bytes;
}

function encodeStringField(fieldNumber: number, str: string): number[] {
  const utf8 = new TextEncoder().encode(str);
  return [...encodeVarint((fieldNumber << 3) | 2), ...encodeVarint(utf8.length), ...utf8];
}

function encodeVarintField(fieldNumber: number, value: number): number[] {
  return [...encodeVarint((fieldNumber << 3) | 0), ...encodeVarint(value)];
}

function encodeMessageField(fieldNumber: number, inner: number[]): number[] {
  return [...encodeVarint((fieldNumber << 3) | 2), ...encodeVarint(inner.length), ...inner];
}

test('parseAnkiMediaProtobuf decodes anki21b media entries with index keys', () => {
  const entry0 = [...encodeStringField(1, 'hello.mp3'), ...encodeVarintField(2, 12345)];
  const entry1 = [...encodeStringField(1, 'cat.png'), ...encodeVarintField(2, 54321)];
  const payload = new Uint8Array([
    ...encodeMessageField(1, entry0),
    ...encodeMessageField(1, entry1),
  ]);

  const parsed = parseAnkiMediaProtobuf(payload);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], { zipKey: '0', name: 'hello.mp3', size: 12345 });
  assert.deepEqual(parsed[1], { zipKey: '1', name: 'cat.png', size: 54321 });
});

test('parseAnkiTemplateConfigProtobuf extracts q_format and a_format', () => {
  const payload = new Uint8Array([
    ...encodeStringField(1, '{{Word}} {{Audio}}'),
    ...encodeStringField(2, '{{FrontSide}}<hr>{{Meaning}}'),
  ]);
  const parsed = parseAnkiTemplateConfigProtobuf(payload);
  assert.equal(parsed.front, '{{Word}} {{Audio}}');
  assert.equal(parsed.back, '{{FrontSide}}<hr>{{Meaning}}');
});

test('extractSoundTokens, extractImgSrcTokens, and rewriteMediaTokens convert to SHA-256 addressing', () => {
  const html =
    'Hello [sound:Hello.mp3] <img src="My%20Cat.png"> [sound:second.ogg] <img src="https://example.com/a.png">';
  assert.deepEqual(extractSoundTokens(html), ['Hello.mp3', 'second.ogg']);
  assert.deepEqual(extractImgSrcTokens(html), ['My Cat.png']);
  assert.equal(extractAllMediaTokens(html).length, 3);

  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);
  const shaC = 'c'.repeat(64);
  const map = new Map<string, string>([
    ['hello.mp3', shaA],
    ['second.ogg', shaB],
    ['my cat.png', shaC],
  ]);

  const rewritten = rewriteMediaTokens(html, map);
  assert.ok(rewritten.includes(`[sound:sha256:${shaA}]`));
  assert.ok(rewritten.includes(`[sound:sha256:${shaB}]`));
  assert.ok(rewritten.includes(`<img data-media-sha256="${shaC}" alt="" loading="lazy">`));
  assert.ok(rewritten.includes('https://example.com/a.png'));
  assert.equal(buildMediaRepoPath(shaA, 'mp3'), `media/aa/${shaA}.mp3`);
});

test('sanitizeApkgHtmlForDarkMode strips scripts, event handlers, and inline dark-mode-breaking colors', () => {
  const dirty =
    '<div style="color: black; background: #fff;" onclick="alert(1)"><font color="red">Привет</font><script>evil()</script><style>.x{color:#000}</style><svg><circle/></svg><form action="/x"></form><a href="javascript:alert(1)">bad</a></div>';
  const clean = sanitizeApkgHtmlForDarkMode(dirty);
  assert.ok(!clean.includes('<script'));
  assert.ok(!clean.includes('<style'));
  assert.ok(!clean.includes('<svg'));
  assert.ok(!clean.includes('<form'));
  assert.ok(!clean.includes('javascript:'));
  assert.ok(!clean.includes('onclick'));
  assert.ok(!clean.includes('style='));
  assert.ok(!clean.includes('color='));
  assert.ok(clean.includes('Привет'));
});

test('buildDecksFromAnki builds :: hierarchy and reuses existing decks', () => {
  const { newDecks, ankiDeckIdToLocalId } = buildDecksFromAnki(
    [
      { id: '1', name: 'English::Phrasal' },
      { id: '2', name: 'English::Idioms' },
    ],
    new Set(['1', '2']),
    [{ id: 'existing-eng', name: 'English', parentId: null }],
    'preset-default',
    1000,
  );

  assert.equal(newDecks.length, 2);
  assert.equal(newDecks[0].name, 'Phrasal');
  assert.equal(newDecks[0].parentId, 'existing-eng');
  assert.equal(newDecks[1].name, 'Idioms');
  assert.equal(newDecks[1].parentId, 'existing-eng');
  assert.equal(ankiDeckIdToLocalId.get('1'), newDecks[0].id);
});

test('convertNotesBatch deduplicates by guid and respects importProgress toggle', () => {
  const notetypeMap = new Map([
    [
      '10',
      {
        id: '10',
        name: 'Basic Custom',
        kind: 'normal' as const,
        fields: ['Word', 'Translation'],
        templates: [{ ordinal: 0, name: 'Card 1', front: '{{Word}}', back: '{{Translation}}' }],
      },
    ],
  ]);

  const rawNotes = [
    { id: 'n1', guid: 'guid-existing', mid: '10', tags: ' verb ', flds: 'go\x1fидти', modSec: 1700000000 },
    { id: 'n2', guid: 'guid-new', mid: '10', tags: ' noun test ', flds: 'cat [sound:cat.mp3]\x1fкот', modSec: 1700000000 },
  ];

  const cardsByNoteId = new Map([
    ['n1', [{ id: 'c1', nid: 'n1', did: '1', ord: 0, modSec: 1700000000, type: 2, queue: 2, due: 100, ivl: 14, factor: 2500, reps: 5, lapses: 0 }]],
    ['n2', [{ id: 'c2', nid: 'n2', did: '1', ord: 0, modSec: 1700000000, type: 2, queue: 2, due: 100, ivl: 14, factor: 2600, reps: 6, lapses: 1 }]],
  ]);

  const shaCat = 'd'.repeat(64);
  const existingGuids = new Set(['guid-existing']);

  const resNewOnly = convertNotesBatch(
    rawNotes,
    cardsByNoteId,
    notetypeMap,
    new Map([['1', 'deck-1']]),
    new Map([['cat.mp3', shaCat]]),
    new Set(existingGuids),
    {
      importProgress: false,
      startingEase: 2.5,
      colCreationSec: 1700000000,
      rolloverHour: 4,
      nextNewOrder: 1,
      nowMs: 1700001000_000,
    },
  );

  assert.equal(resNewOnly.skippedDuplicates, 1);
  assert.equal(resNewOnly.notes.length, 1);
  assert.equal(resNewOnly.notes[0].guid, 'guid-new');
  assert.equal(resNewOnly.notes[0].fields.Word, `cat [sound:sha256:${shaCat}]`);
  assert.deepEqual(resNewOnly.notes[0].tags, ['noun', 'test']);
  assert.equal(resNewOnly.cards[0].state, 'new');
  assert.equal(resNewOnly.cards[0].reps, 0);

  const cardWithProgress = convertAnkiCardToState(
    cardsByNoteId.get('n2')![0],
    'note-x',
    'deck-1',
    1,
    {
      importProgress: true,
      startingEase: 2.5,
      colCreationSec: 1700000000,
      rolloverHour: 4,
      nowMs: 1700001000_000,
    },
  );
  assert.equal(cardWithProgress.state, 'review');
  assert.equal(cardWithProgress.intervalDays, 14);
  assert.equal(cardWithProgress.easeFactor, 2.6);
  assert.equal(cardWithProgress.reps, 6);

  // Verify custom Anki notetype renders audio properly
  const convertedNt = convertAnkiNotetype(notetypeMap.get('10')!, 1000);
  const rendered = renderCardContent(resNewOnly.notes[0], convertedNt, 0);
  assert.deepEqual(rendered.audioFront, [`sha256:${shaCat}`]);
  assert.equal(rendered.frontHtml, 'cat');
});

test('chooseCollectionEntry prioritizes anki21b over anki21 over anki2', () => {
  assert.deepEqual(chooseCollectionEntry(['collection.anki2', 'collection.anki21', 'collection.anki21b']), {
    entryName: 'collection.anki21b',
    format: 'anki21b',
  });
  assert.deepEqual(chooseCollectionEntry(['collection.anki2', 'collection.anki21']), {
    entryName: 'collection.anki21',
    format: 'anki21',
  });
  assert.deepEqual(chooseCollectionEntry(['collection.anki2']), {
    entryName: 'collection.anki2',
    format: 'anki2',
  });
  assert.equal(chooseCollectionEntry(['media']), null);
});

test('isValidWasmMagic and hasZstdMagic accurately identify binary headers', () => {
  assert.equal(isValidWasmMagic(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00])), true);
  assert.equal(isValidWasmMagic(new Uint8Array([0x3c, 0x21, 0x44, 0x4f, 0x43, 0x54])), false); // <!DOCT
  assert.equal(hasZstdMagic(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00])), true);
  assert.equal(hasZstdMagic(new Uint8Array([0x7b, 0x22, 0x30, 0x22])), false); // {"0"
});

test('computeDeterministicGuid produces stable unique fallback GUIDs', () => {
  const g1 = computeDeterministicGuid('10', 'cat\x1fкот');
  const g2 = computeDeterministicGuid('10', 'cat\x1fкот');
  const g3 = computeDeterministicGuid('10', 'dog\x1fсобака');
  assert.equal(g1, g2);
  assert.notEqual(g1, g3);
  assert.ok(g1.startsWith('karta_auto_'));
});

test('convertAnkiCardToState guards against factor=0, negative ivl seconds, and NaN/Infinity', () => {
  const card = convertAnkiCardToState(
    {
      id: 'c-bad',
      nid: 'n-bad',
      did: '1',
      ord: 0,
      modSec: Number.NaN,
      type: 1, // learning
      queue: 1,
      due: Number.POSITIVE_INFINITY,
      ivl: -600, // 600 seconds learning interval
      factor: 0,
      reps: 1,
      lapses: -3,
    },
    'note-1',
    'deck-1',
    0,
    {
      importProgress: true,
      startingEase: 2.5,
      colCreationSec: 1700000000,
      rolloverHour: 4,
      nowMs: 1700001000_000,
    },
  );

  assert.equal(card.state, 'learning');
  assert.equal(card.easeFactor, 2.5);
  assert.equal(card.lapses, 0);
  assert.equal(card.intervalDays, 0);
  assert.ok(Number.isFinite(card.updatedAt));
  assert.equal(card.learningDueTs, 1700001000_000 + 600_000);
});

test('splitAnkiFields preserves empty fields and buildMediaLookupKeys handles entities and NFC/NFD', () => {
  assert.deepEqual(splitAnkiFields('hello\x1f\x1fмир\x1f', ['A', 'B', 'C', 'D']), {
    A: 'hello',
    B: '',
    C: 'мир',
    D: '',
  });

  const nfd = 'Cafe\u0301 &amp; Tea.mp3'; // decomposed é + HTML entity
  const keys = buildMediaLookupKeys(nfd);
  assert.ok(keys.includes('café & tea.mp3'.normalize('NFC')));
  assert.ok(keys.includes('café & tea.mp3'.normalize('NFD')));

  const imgHtml = '<img src="Cafe%CC%81%20%26amp%3B%20Tea.png">';
  const tokens = extractImgSrcTokens(imgHtml);
  assert.equal(tokens.length, 1);
});

test('mergeMediaOriginalNames deduplicates and caps list at 5 aliases', () => {
  const merged = mergeMediaOriginalNames(['a.mp3', 'b.mp3', 'c.mp3'], ['c.mp3', 'd.mp3', 'e.mp3', 'f.mp3', 'g.mp3']);
  assert.equal(merged.length, 5);
  assert.deepEqual(merged, ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3', 'e.mp3']);
});

