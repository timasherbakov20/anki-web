import {
  DEFAULT_NOTE_TYPES,
  SCHEMA_VERSION,
  type CardState,
  type Deck,
  type Note,
  type NoteType,
} from '../schema';
import { createId } from '../id';
import { expectedCardOrdinals } from '../templates';
import { createInitialCardState } from '../srs/sm2';
import type {
  LibraryCatalog,
  LibraryCatalogDeck,
  LibraryDeckDocument,
  LibraryInstallBatch,
  LibraryInstallMode,
  LibraryMediaEntry,
  LibraryNoteEntry,
  LibrarySubscriptionUpdateResult,
} from './types';

export const DEFAULT_LIBRARY_URL = './library/index.json';

/**
 * Разрешает только безопасные URL для публичных каталогов:
 * - относительные пути (`./...` или `...` без схемы и без `//`)
 * - `https://...`
 * Блокирует `javascript:`, `data:`, `file:`, `http://` и т.д.
 */
export function validateLibraryUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Укажите URL каталога index.json.' };
  }
  if (/[\s<>]/.test(trimmed)) {
    return { ok: false, error: 'URL не должен содержать пробелы или спецсимволы.' };
  }
  if (trimmed.startsWith('//')) {
    return { ok: false, error: 'Используйте полный адрес https:// или относительный путь ./.' };
  }
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') {
        return { ok: false, error: 'Разрешены только безопасные адреса https://.' };
      }
      return { ok: true, url: parsed.toString() };
    } catch {
      return { ok: false, error: 'Некорректный формат URL.' };
    }
  }
  if (trimmed.startsWith('./') || trimmed.startsWith('/') || !trimmed.includes('..')) {
    return { ok: true, url: trimmed };
  }
  return { ok: false, error: 'Некорректный относительный путь.' };
}

/**
 * Разрешает относительный путь (`./decks/foo.json`) относительно URL каталога (`index.json`).
 */
export function resolveLibraryRelativeUrl(catalogUrl: string, targetUrl: string): string {
  const trimmedTarget = targetUrl.trim();
  if (/^https:\/\//i.test(trimmedTarget)) {
    return trimmedTarget;
  }
  const base = /^https:\/\//i.test(catalogUrl)
    ? catalogUrl
    : typeof window !== 'undefined'
      ? new URL(catalogUrl, window.location.href).toString()
      : new URL(catalogUrl, 'https://example.local/').toString();
  return new URL(trimmedTarget, base).toString();
}

/**
 * Сравнивает семантические версии вида `1.0.0`, `1.2.1`, `2.0`.
 * Возвращает > 0 если `a > b`, < 0 если `a < b`, 0 если равны.
 */
export function compareVersions(a: string, b: string): number {
  const pa = a
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = b
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da - db;
  }
  return 0;
}

export function buildLibraryNoteGuid(libraryId: string, remoteDeckId: string, remoteNoteId: string): string {
  return `lib:${libraryId}:${remoteDeckId}:${remoteNoteId}`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Валидирует и разбирает JSON-каталог `index.json`.
 */
export function parseLibraryCatalog(raw: unknown): LibraryCatalog {
  if (!isPlainObject(raw)) {
    throw new Error('Каталог библиотеки должен быть JSON-объектом.');
  }
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`Неподдерживаемая версия каталога (ожидается schemaVersion: ${SCHEMA_VERSION}).`);
  }
  if (typeof raw.libraryId !== 'string' || !raw.libraryId.trim()) {
    throw new Error('В каталоге отсутствует libraryId.');
  }
  if (!Array.isArray(raw.decks)) {
    throw new Error('В каталоге отсутствует массив decks.');
  }

  const decks: LibraryCatalogDeck[] = raw.decks.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new Error(`Некорректная запись колоды #${idx + 1}.`);
    }
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const deckUrl = typeof item.deckUrl === 'string' ? item.deckUrl.trim() : '';
    const version = typeof item.version === 'string' ? item.version.trim() : '1.0.0';
    if (!id || !title || !deckUrl) {
      throw new Error(`У колоды #${idx + 1} должны быть поля id, title и deckUrl.`);
    }
    const urlCheck = validateLibraryUrl(deckUrl);
    if (!urlCheck.ok) {
      throw new Error(`Некорректный deckUrl у колоды «${title}»: ${urlCheck.error}`);
    }
    return {
      id,
      title,
      description: typeof item.description === 'string' ? item.description : '',
      language: typeof item.language === 'string' ? item.language : undefined,
      version,
      cardCount: typeof item.cardCount === 'number' && Number.isFinite(item.cardCount) ? item.cardCount : 0,
      noteCount: typeof item.noteCount === 'number' && Number.isFinite(item.noteCount) ? item.noteCount : 0,
      hasAudio: Boolean(item.hasAudio),
      deckUrl: urlCheck.url,
      tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string') : [],
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : undefined,
    };
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    libraryId: raw.libraryId.trim(),
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Каталог колод',
    description: typeof raw.description === 'string' ? raw.description : undefined,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined,
    decks,
  };
}

/**
 * Валидирует и разбирает JSON-файл конкретной колоды из библиотеки.
 */
export function parseLibraryDeckDocument(raw: unknown): LibraryDeckDocument {
  if (!isPlainObject(raw)) {
    throw new Error('Файл колоды должен быть JSON-объектом.');
  }
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`Неподдерживаемая версия колоды (ожидается schemaVersion: ${SCHEMA_VERSION}).`);
  }
  const libraryId = typeof raw.libraryId === 'string' ? raw.libraryId.trim() : '';
  const deckId = typeof raw.deckId === 'string' ? raw.deckId.trim() : '';
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const version = typeof raw.version === 'string' ? raw.version.trim() : '1.0.0';
  if (!libraryId || !deckId || !title) {
    throw new Error('В файле колоды должны быть libraryId, deckId и title.');
  }
  if (!Array.isArray(raw.notes)) {
    throw new Error('В файле колоды отсутствует массив notes.');
  }

  const notes: LibraryNoteEntry[] = raw.notes.map((n, idx) => {
    if (!isPlainObject(n)) {
      throw new Error(`Некорректная заметка #${idx + 1}.`);
    }
    const remoteId = typeof n.remoteId === 'string' ? n.remoteId.trim() : '';
    const noteTypeId = typeof n.noteTypeId === 'string' ? n.noteTypeId.trim() : 'nt-basic';
    if (!remoteId) {
      throw new Error(`У заметки #${idx + 1} отсутствует remoteId.`);
    }
    const fields: Record<string, string> = {};
    if (isPlainObject(n.fields)) {
      for (const [k, v] of Object.entries(n.fields)) {
        if (typeof v === 'string') fields[k] = v;
      }
    }
    const tags = Array.isArray(n.tags)
      ? n.tags.filter((t): t is string => typeof t === 'string')
      : [];
    return { remoteId, noteTypeId, fields, tags };
  });

  const noteTypes: NoteType[] = Array.isArray(raw.noteTypes)
    ? (raw.noteTypes.filter((nt) => isPlainObject(nt) && typeof nt.id === 'string') as unknown as NoteType[])
    : [];

  const media: LibraryMediaEntry[] = Array.isArray(raw.media)
    ? raw.media
        .filter((m): m is Record<string, unknown> => isPlainObject(m))
        .filter(
          (m) =>
            typeof m.sha256 === 'string' &&
            /^[a-f0-9]{64}$/i.test(m.sha256) &&
            typeof m.url === 'string' &&
            validateLibraryUrl(m.url).ok,
        )
        .map((m) => ({
          sha256: (m.sha256 as string).toLowerCase(),
          url: m.url as string,
          ext: typeof m.ext === 'string' ? m.ext.toLowerCase() : 'mp3',
          mimeType: typeof m.mimeType === 'string' ? m.mimeType : 'audio/mpeg',
          size: typeof m.size === 'number' ? m.size : 0,
          originalName: typeof m.originalName === 'string' ? m.originalName : undefined,
        }))
    : [];

  return {
    schemaVersion: SCHEMA_VERSION,
    libraryId,
    deckId,
    version,
    title,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    hasAudio: Boolean(raw.hasAudio) || media.length > 0,
    noteTypes,
    notes,
    media,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined,
  };
}

function resolveNoteType(
  noteTypeId: string,
  docNoteTypes: NoteType[],
  existingNoteTypes: NoteType[],
): NoteType {
  const fromExisting = existingNoteTypes.find((nt) => nt.id === noteTypeId);
  if (fromExisting) return fromExisting;
  const fromDoc = docNoteTypes.find((nt) => nt.id === noteTypeId);
  if (fromDoc) return fromDoc;
  const fromDefault = DEFAULT_NOTE_TYPES.find((nt) => nt.id === noteTypeId);
  if (fromDefault) return fromDefault;
  return DEFAULT_NOTE_TYPES[0];
}

/**
 * Готовит пакет для установки колоды из библиотеки:
 * - mode: 'copy' — независимая копия без `deck.source` и без привязки guid
 * - mode: 'subscribe' — подписка с `deck.source` и детерминированным guid для обновлений
 */
export function buildLibraryInstallBatch(input: {
  doc: LibraryDeckDocument;
  libraryUrl: string;
  mode: LibraryInstallMode;
  existingNoteTypes: NoteType[];
  presetId: string;
  startingEase: number;
  sortOrder: number;
  existingMaxNewOrder: number;
  nowMs?: number;
  idGen?: (prefix: string) => string;
}): LibraryInstallBatch {
  const nowMs = input.nowMs ?? Date.now();
  const makeId = input.idGen ?? createId;
  const deckId = makeId('deck');
  const docNoteTypes = input.doc.noteTypes ?? [];

  const noteTypesMap = new Map<string, NoteType>();
  for (const nt of docNoteTypes) {
    if (!input.existingNoteTypes.some((e) => e.id === nt.id)) {
      noteTypesMap.set(nt.id, { ...nt, updatedAt: nt.updatedAt ?? nowMs });
    }
  }

  const deck: Deck = {
    id: deckId,
    name: input.doc.title,
    parentId: null,
    presetId: input.presetId,
    description: input.doc.description,
    sortOrder: input.sortOrder,
    ...(input.mode === 'subscribe'
      ? {
          source: {
            libraryId: input.doc.libraryId,
            libraryUrl: input.libraryUrl,
            remoteDeckId: input.doc.deckId,
            remoteVersion: input.doc.version,
            subscribedAt: nowMs,
            lastCheckedAt: nowMs,
          },
        }
      : {}),
    createdAt: nowMs,
    updatedAt: nowMs,
  };

  const notes: Note[] = [];
  const cards: CardState[] = [];
  let nextNewOrder = input.existingMaxNewOrder + 1;

  for (const entry of input.doc.notes) {
    const nt = resolveNoteType(entry.noteTypeId, docNoteTypes, input.existingNoteTypes);
    const noteId = makeId('note');
    const fieldUpdatedAt: Record<string, number> = {};
    for (const k of Object.keys(entry.fields)) {
      fieldUpdatedAt[k] = nowMs;
    }

    const note: Note = {
      id: noteId,
      deckId,
      noteTypeId: nt.id,
      fields: { ...entry.fields },
      fieldUpdatedAt,
      tags: Array.from(new Set(entry.tags ?? [])),
      ...(input.mode === 'subscribe'
        ? { guid: buildLibraryNoteGuid(input.doc.libraryId, input.doc.deckId, entry.remoteId) }
        : {}),
      createdAt: nowMs,
      updatedAt: nowMs,
    };

    const ordinals = expectedCardOrdinals(note, nt);
    notes.push(note);
    for (const ord of ordinals) {
      cards.push(
        createInitialCardState({
          id: makeId('card'),
          noteId,
          deckId,
          templateOrdinal: ord,
          newOrder: nextNewOrder++,
          startingEase: input.startingEase,
          nowMs,
        }),
      );
    }
  }

  return {
    deck,
    noteTypes: Array.from(noteTypesMap.values()),
    notes,
    cards,
  };
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

function areFieldRecordsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if ((a[k] ?? '') !== (b[k] ?? '')) return false;
  }
  return true;
}

/**
 * Обновляет подписанную колоду из удалённого JSON-файла:
 * - Обновляет изменённые поля/теги существующих заметок (по guid)
 * - Добавляет новые заметки и их новые карточки (`state: 'new'`)
 * - НИКОГДА не сбрасывает и не изменяет существующие `CardState` или `revlog`!
 */
export function computeSubscriptionUpdate(input: {
  deck: Deck;
  doc: LibraryDeckDocument;
  existingNotes: Note[];
  existingCards: CardState[];
  existingNoteTypes: NoteType[];
  startingEase: number;
  existingMaxNewOrder: number;
  nowMs?: number;
  idGen?: (prefix: string) => string;
}): LibrarySubscriptionUpdateResult {
  if (!input.deck.source) {
    throw new Error('Эта колода не является подпиской.');
  }
  const nowMs = input.nowMs ?? Date.now();
  const makeId = input.idGen ?? createId;
  const docNoteTypes = input.doc.noteTypes ?? [];

  const noteTypesToUpsert: NoteType[] = [];
  for (const nt of docNoteTypes) {
    if (!input.existingNoteTypes.some((e) => e.id === nt.id)) {
      noteTypesToUpsert.push({ ...nt, updatedAt: nt.updatedAt ?? nowMs });
    }
  }

  const deckNotes = input.existingNotes.filter((n) => n.deckId === input.deck.id);
  const byGuid = new Map<string, Note>();
  for (const n of deckNotes) {
    if (n.guid) byGuid.set(n.guid, n);
  }

  const notesToUpdate: Note[] = [];
  const newNotes: Note[] = [];
  const newCards: CardState[] = [];
  let unchangedCount = 0;
  let nextNewOrder = input.existingMaxNewOrder + 1;

  for (const entry of input.doc.notes) {
    const guid = buildLibraryNoteGuid(input.doc.libraryId, input.doc.deckId, entry.remoteId);
    const existing = byGuid.get(guid);
    const incomingTags = Array.from(new Set(entry.tags ?? []));
    const nt = resolveNoteType(entry.noteTypeId, docNoteTypes, input.existingNoteTypes);

    if (existing) {
      const fieldsEqual = areFieldRecordsEqual(existing.fields, entry.fields);
      const tagsEqual = areStringArraysEqual(existing.tags, incomingTags);

      if (fieldsEqual && tagsEqual) {
        unchangedCount++;
        continue;
      }

      const fieldUpdatedAt: Record<string, number> = { ...existing.fieldUpdatedAt };
      for (const [k, v] of Object.entries(entry.fields)) {
        if ((existing.fields[k] ?? '') !== v) {
          fieldUpdatedAt[k] = nowMs;
        }
      }
      notesToUpdate.push({
        ...existing,
        fields: { ...existing.fields, ...entry.fields },
        fieldUpdatedAt,
        tags: incomingTags,
        updatedAt: nowMs,
      });

      // Если у обновлённой заметки появились новые карточки (например, новый cloze),
      // добавляем только недостающие ординалы — существующие CardState не трогаем!
      const existingOrdinals = new Set(
        input.existingCards.filter((c) => c.noteId === existing.id).map((c) => c.templateOrdinal),
      );
      const updatedNoteForOrd: Note = {
        ...existing,
        fields: { ...existing.fields, ...entry.fields },
      };
      for (const ord of expectedCardOrdinals(updatedNoteForOrd, nt)) {
        if (!existingOrdinals.has(ord)) {
          newCards.push(
            createInitialCardState({
              id: makeId('card'),
              noteId: existing.id,
              deckId: input.deck.id,
              templateOrdinal: ord,
              newOrder: nextNewOrder++,
              startingEase: input.startingEase,
              nowMs,
            }),
          );
        }
      }
    } else {
      const noteId = makeId('note');
      const fieldUpdatedAt: Record<string, number> = {};
      for (const k of Object.keys(entry.fields)) {
        fieldUpdatedAt[k] = nowMs;
      }
      const note: Note = {
        id: noteId,
        deckId: input.deck.id,
        noteTypeId: nt.id,
        fields: { ...entry.fields },
        fieldUpdatedAt,
        tags: incomingTags,
        guid,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      newNotes.push(note);

      for (const ord of expectedCardOrdinals(note, nt)) {
        newCards.push(
          createInitialCardState({
            id: makeId('card'),
            noteId,
            deckId: input.deck.id,
            templateOrdinal: ord,
            newOrder: nextNewOrder++,
            startingEase: input.startingEase,
            nowMs,
          }),
        );
      }
    }
  }

  const updatedDeck: Deck = {
    ...input.deck,
    description: input.doc.description ?? input.deck.description,
    source: {
      ...input.deck.source,
      remoteVersion: input.doc.version,
      lastCheckedAt: nowMs,
    },
    updatedAt: nowMs,
  };

  return {
    updatedDeck,
    noteTypesToUpsert,
    notesToUpdate,
    newNotes,
    newCards,
    updatedCount: notesToUpdate.length,
    addedCount: newNotes.length,
    unchangedCount,
  };
}
