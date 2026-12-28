import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDecksFromAnki,
  buildMediaRepoPath,
  convertAnkiCardToState,
  convertAnkiNotetype,
  convertNotesBatch,
  extractAllMediaTokens,
  extractImgSrcTokens,
  extractSoundTokens,
  parseAnkiMediaProtobuf,
  parseAnkiTemplateConfigProtobuf,
  rewriteMediaTokens,
  sanitizeApkgHtmlForDarkMode,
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
    '<div style="color: black; background: #fff;" onclick="alert(1)"><font color="red">Привет</font><script>evil()</script></div>';
  const clean = sanitizeApkgHtmlForDarkMode(dirty);
  assert.ok(!clean.includes('<script'));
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
