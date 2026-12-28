import { createId } from '../id';
import type { CardState, CardTemplate, Deck, Note, NoteType, NoteTypeKind } from '../schema';
import { createInitialCardState } from '../srs/sm2';
import { extractAllMediaTokens, rewriteMediaTokens, sanitizeApkgHtmlForDarkMode } from './mediaRefs';
import type { ApkgCollectionFormat } from './types';

export interface RawAnkiDeck {
  id: string;
  name: string; // может содержать иерархию "Родитель::Потомки"
}

export interface RawAnkiNotetype {
  id: string;
  name: string;
  kind: 'normal' | 'cloze';
  fields: string[];
  templates: Array<{ ordinal: number; name: string; front: string; back: string }>;
}

export interface RawAnkiNote {
  id: string;
  guid: string;
  mid: string; // notetype id
  tags: string; // разделены пробелами
  flds: string; // разделены \x1f
  modSec: number;
}

export interface RawAnkiCard {
  id: string;
  nid: string; // note id
  did: string; // deck id
  ord: number;
  modSec: number;
  /** Anki: 0=new, 1=learning, 2=review, 3=relearning */
  type: number;
  /** Anki: -1=suspended, -2/-3=buried, 0=new, 1=learning, 2=review, 3=day learning */
  queue: number;
  due: number;
  ivl: number;
  /** Anki ease factor в промилле, например 2500 = 2.5 */
  factor: number;
  reps: number;
  lapses: number;
}

export interface ConvertAnkiOptions {
  selectedAnkiDeckIds: Set<string>;
  importProgress: boolean;
  existingNoteGuids: Set<string>;
  existingDecks: Array<{ id: string; name: string; parentId: string | null }>;
  defaultPresetId: string;
  startingEase: number;
  rolloverHour: number;
  maxNewOrder: number;
  colCreationSec: number;
  nowMs?: number;
}

/**
 * Проверяет первые 4 байта WebAssembly (\0asm = 0x00, 0x61, 0x73, 0x6d).
 */
export function isValidWasmMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d
  );
}

/**
 * Выбирает приоритетную базу Anki внутри .apkg:
 * collection.anki21b → collection.anki21 → collection.anki2.
 */
export function chooseCollectionEntry(names: Iterable<string>): {
  entryName: string;
  format: ApkgCollectionFormat;
} | null {
  const byNormalized = new Map<string, string>();
  for (const name of names) {
    const norm = name.replace(/^\.\//, '').trim().toLowerCase();
    if (!byNormalized.has(norm)) {
      byNormalized.set(norm, name);
    }
  }

  const candidates: Array<{ key: string; format: ApkgCollectionFormat }> = [
    { key: 'collection.anki21b', format: 'anki21b' },
    { key: 'collection.anki21', format: 'anki21' },
    { key: 'collection.anki2', format: 'anki2' },
  ];

  for (const c of candidates) {
    const actual = byNormalized.get(c.key);
    if (actual) {
      return { entryName: actual, format: c.format };
    }
  }
  return null;
}

/**
 * Детерминированный fallback-хэш для заметок без guid (защита от дублей при повторном импорте).
 */
export function computeDeterministicGuid(mid: string, flds: string): string {
  const input = `${mid}\x1f${flds}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `karta_auto_${part1}${part2}`;
}

/**
 * Разбивает поле `flds` Anki (разделитель 0x1f) в Record по именам полей notetype,
 * сохраняя пустые поля.
 */
export function splitAnkiFields(flds: string, fieldNames: string[]): Record<string, string> {
  const safeFlds = typeof flds === 'string' ? flds : '';
  const parts = safeFlds.split('\x1f');
  const out: Record<string, string> = {};
  const count = Math.max(fieldNames.length, parts.length);
  for (let i = 0; i < count; i++) {
    const key = fieldNames[i] ?? `Field${i + 1}`;
    out[key] = sanitizeApkgHtmlForDarkMode(parts[i] ?? '');
  }
  return out;
}

/**
 * Парсит строку тегов Anki (обычно " tag1 tag2 ").
 */
export function parseAnkiTags(tagsRaw: string | null | undefined): string[] {
  if (!tagsRaw || typeof tagsRaw !== 'string') return [];
  return Array.from(
    new Set(
      tagsRaw
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  );
}

/**
 * Строит иерархию колод из названий вида "Английский::Фразовые::База",
 * переиспользуя уже существующие колоды с совпадающим путём.
 */
export function buildDecksFromAnki(
  rawDecks: RawAnkiDeck[],
  selectedIds: Set<string>,
  existingDecks: Array<{ id: string; name: string; parentId: string | null }>,
  defaultPresetId: string,
  nowMs = Date.now(),
): { newDecks: Deck[]; ankiDeckIdToLocalId: Map<string, string> } {
  // Строим карту existing path -> local id
  const existingById = new Map(existingDecks.map((d) => [d.id, d]));
  const existingPathToId = new Map<string, string>();

  for (const d of existingDecks) {
    const parts = [d.name];
    let cur = d.parentId ? existingById.get(d.parentId) : undefined;
    let guard = 0;
    while (cur && guard < 16) {
      parts.unshift(cur.name);
      cur = cur.parentId ? existingById.get(cur.parentId) : undefined;
      guard++;
    }
    existingPathToId.set(parts.join('::').toLowerCase(), d.id);
  }

  const createdPathToId = new Map<string, string>();
  const newDecks: Deck[] = [];
  const ankiDeckIdToLocalId = new Map<string, string>();
  let sortCursor = existingDecks.length;

  const ensurePath = (fullPath: string): string => {
    const segments = fullPath
      .split('::')
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) segments.push('Импортированная колода');

    let parentId: string | null = null;
    let accPath = '';

    for (const seg of segments) {
      accPath = accPath ? `${accPath}::${seg}` : seg;
      const key = accPath.toLowerCase();
      const found = createdPathToId.get(key) ?? existingPathToId.get(key);
      if (found) {
        parentId = found;
        continue;
      }
      const id = createId('deck');
      const deck: Deck = {
        id,
        name: seg,
        parentId,
        presetId: defaultPresetId,
        sortOrder: sortCursor++,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      newDecks.push(deck);
      createdPathToId.set(key, id);
      parentId = id;
    }

    return parentId!;
  };

  for (const raw of rawDecks) {
    if (!selectedIds.has(raw.id)) continue;
    const localId = ensurePath(raw.name);
    ankiDeckIdToLocalId.set(raw.id, localId);
  }

  return { newDecks, ankiDeckIdToLocalId };
}

/**
 * Конвертирует Anki notetype в наш NoteType, очищая шаблоны от <style>/<script> и жёстких цветов.
 */
export function convertAnkiNotetype(raw: RawAnkiNotetype, nowMs = Date.now()): NoteType {
  const kind: NoteTypeKind =
    raw.kind === 'cloze'
      ? 'cloze'
      : raw.templates.length >= 2
        ? 'basic_reversed'
        : 'basic';

  const fields =
    raw.fields.length > 0
      ? raw.fields
      : kind === 'cloze'
        ? ['Text', 'Extra']
        : ['Front', 'Back'];
  const templates: CardTemplate[] =
    raw.templates.length > 0
      ? raw.templates.map((t) => ({
          ordinal: Number.isFinite(t.ordinal) ? t.ordinal : 0,
          name: t.name || `Карточка ${(Number.isFinite(t.ordinal) ? t.ordinal : 0) + 1}`,
          front: sanitizeApkgHtmlForDarkMode(t.front || '') || `{{${fields[0]}}}`,
          back:
            sanitizeApkgHtmlForDarkMode(t.back || '') || `{{${fields[1] ?? fields[0]}}}`,
        }))
      : [
          {
            ordinal: 0,
            name: kind === 'cloze' ? 'Cloze' : 'Основная',
            front: kind === 'cloze' ? `{{cloze:${fields[0]}}}` : `{{${fields[0]}}}`,
            back:
              kind === 'cloze'
                ? `{{cloze:${fields[0]}}}`
                : `{{${fields[1] ?? fields[0]}}}`,
          },
        ];

  return {
    id: `nt_anki_${raw.id}`,
    name: raw.name || 'Импортированный тип',
    kind,
    fields,
    templates,
    updatedAt: nowMs,
  };
}

const MIN_VALID_EPOCH_SEC = 631_152_000; // 1990-01-01
const MAX_VALID_EPOCH_SEC = 7_258_118_400; // 2200-01-01

function safeEpochSec(sec: number, fallbackMs: number): number {
  if (Number.isFinite(sec) && sec >= MIN_VALID_EPOCH_SEC && sec <= MAX_VALID_EPOCH_SEC) {
    return sec;
  }
  return Math.floor(fallbackMs / 1000);
}

/**
 * Конвертирует строку карточки Anki в наш `CardState`.
 * Корректно обрабатывает factor=0/NaN, отрицательный ivl (секунды), due относительно col.crt и битые даты.
 */
export function convertAnkiCardToState(
  raw: RawAnkiCard,
  localNoteId: string,
  localDeckId: string,
  newOrder: number,
  options: {
    importProgress: boolean;
    startingEase: number;
    colCreationSec: number;
    rolloverHour: number;
    nowMs: number;
  },
): CardState {
  const safeStartingEase =
    Number.isFinite(options.startingEase) && options.startingEase >= 1.3
      ? options.startingEase
      : 2.5;
  const base = createInitialCardState({
    id: createId('card'),
    noteId: localNoteId,
    deckId: localDeckId,
    templateOrdinal: Number.isFinite(raw.ord) && raw.ord >= 0 ? Math.floor(raw.ord) : 0,
    newOrder,
    startingEase: safeStartingEase,
    nowMs: options.nowMs,
  });

  if (!options.importProgress) {
    return base;
  }

  const easeFactor =
    Number.isFinite(raw.factor) && raw.factor >= 1300
      ? Math.min(5.0, Math.max(1.3, raw.factor / 1000))
      : safeStartingEase;
  const suspended = raw.queue === -1;
  const updatedAt =
    Number.isFinite(raw.modSec) && raw.modSec >= MIN_VALID_EPOCH_SEC && raw.modSec <= MAX_VALID_EPOCH_SEC
      ? raw.modSec * 1000
      : options.nowMs;
  const colCrt = safeEpochSec(options.colCreationSec, options.nowMs);
  const rollover = Number.isFinite(options.rolloverHour) ? options.rolloverHour : 4;
  const reps = Number.isFinite(raw.reps) && raw.reps > 0 ? Math.floor(raw.reps) : 0;
  const lapses = Number.isFinite(raw.lapses) && raw.lapses > 0 ? Math.floor(raw.lapses) : 0;

  // В Anki отрицательный ivl означает секунды, а не дни
  const rawIvl = Number.isFinite(raw.ivl) ? raw.ivl : 0;
  const intervalDaysSafe = rawIvl >= 0 ? Math.min(36_500, rawIvl) : 0;

  // Новая карточка
  if (raw.type === 0) {
    return { ...base, suspended, easeFactor, updatedAt };
  }

  // Карточка на обучении / переучивании
  if (raw.type === 1 || raw.type === 3) {
    let learningDueTs = options.nowMs;
    if (Number.isFinite(raw.due) && raw.queue === 3 && Math.abs(raw.due) < 100_000) {
      learningDueTs = (colCrt + raw.due * 86_400) * 1000;
    } else if (
      Number.isFinite(raw.due) &&
      raw.due >= MIN_VALID_EPOCH_SEC &&
      raw.due <= MAX_VALID_EPOCH_SEC
    ) {
      learningDueTs = raw.due * 1000;
    } else if (rawIvl < 0 && Math.abs(rawIvl) < 86_400 * 30) {
      // Отрицательный ivl — длительность шага в секундах
      learningDueTs = options.nowMs + Math.abs(rawIvl) * 1000;
    }
    if (!Number.isFinite(learningDueTs)) {
      learningDueTs = options.nowMs;
    }

    return {
      ...base,
      state: raw.type === 3 ? 'relearning' : 'learning',
      newOrder: null,
      learningDueTs,
      reviewDueDay: null,
      stepIndex: 0,
      intervalDays: intervalDaysSafe,
      easeFactor,
      reps,
      lapses,
      suspended,
      lastReviewTs: reps > 0 ? updatedAt : null,
      updatedAt,
    };
  }

  // Карточка в режиме повторения (type === 2)
  // В Anki due для review — это количество дней от времени создания коллекции (col.crt)
  const rawDue = Number.isFinite(raw.due) && Math.abs(raw.due) < 100_000 ? raw.due : 0;
  const dueMs = (colCrt + rawDue * 86_400) * 1000;
  const shiftedMs = dueMs - rollover * 3_600_000;
  let reviewDueDay = Math.floor(shiftedMs / 86_400_000);
  if (!Number.isFinite(reviewDueDay) || reviewDueDay < 7300 || reviewDueDay > 84000) {
    reviewDueDay = Math.floor((options.nowMs - rollover * 3_600_000) / 86_400_000);
  }

  return {
    ...base,
    state: 'review',
    newOrder: null,
    learningDueTs: null,
    reviewDueDay,
    stepIndex: 0,
    intervalDays: Math.max(1, rawIvl > 0 ? Math.min(36_500, Math.round(rawIvl)) : 1),
    easeFactor,
    reps,
    lapses,
    suspended,
    lastReviewTs: reps > 0 ? updatedAt : null,
    updatedAt,
  };
}

/**
 * Подсчитывает дубли по `guid`, новые заметки, карточки и уникальные имена медиафайлов.
 */
export function collectNoteMediaNames(notes: RawAnkiNote[], notetypeMap: Map<string, RawAnkiNotetype>): Set<string> {
  const names = new Set<string>();
  for (const n of notes) {
    const nt = notetypeMap.get(n.mid);
    const fields = splitAnkiFields(n.flds, nt?.fields ?? []);
    for (const val of Object.values(fields)) {
      for (const ref of extractAllMediaTokens(val)) {
        names.add(ref);
      }
    }
  }
  return names;
}

/**
 * Конвертирует партию заметок Anki с дедупликацией по `guid` и переписыванием медиа-токенов на SHA-256.
 */
export function convertNotesBatch(
  rawNotes: RawAnkiNote[],
  cardsByNoteId: Map<string, RawAnkiCard[]>,
  notetypeMap: Map<string, RawAnkiNotetype>,
  ankiDeckIdToLocalId: Map<string, string>,
  nameToSha256: Map<string, string>,
  existingGuids: Set<string>,
  options: {
    importProgress: boolean;
    startingEase: number;
    colCreationSec: number;
    rolloverHour: number;
    nextNewOrder: number;
    nowMs: number;
  },
): {
  notes: Note[];
  cards: CardState[];
  skippedDuplicates: number;
  nextNewOrder: number;
} {
  const notes: Note[] = [];
  const cards: CardState[] = [];
  let skippedDuplicates = 0;
  let orderCursor = options.nextNewOrder;

  for (const rawNote of rawNotes) {
    const trimmedGuid = typeof rawNote.guid === 'string' ? rawNote.guid.trim() : '';
    const effectiveGuid = trimmedGuid || computeDeterministicGuid(rawNote.mid, rawNote.flds);
    if (existingGuids.has(effectiveGuid)) {
      skippedDuplicates++;
      continue;
    }

    const noteCards = cardsByNoteId.get(rawNote.id) ?? [];
    if (noteCards.length === 0) continue;

    const primaryDeckId = ankiDeckIdToLocalId.get(noteCards[0].did);
    if (!primaryDeckId) continue;

    const nt = notetypeMap.get(rawNote.mid);
    const rawFields = splitAnkiFields(rawNote.flds, nt?.fields ?? []);
    const fields: Record<string, string> = {};
    const fieldUpdatedAt: Record<string, number> = {};
    const modMs =
      Number.isFinite(rawNote.modSec) && rawNote.modSec > 0
        ? rawNote.modSec * 1000
        : options.nowMs;

    for (const [k, v] of Object.entries(rawFields)) {
      fields[k] = rewriteMediaTokens(v, nameToSha256);
      fieldUpdatedAt[k] = modMs;
    }

    const localNoteId = createId('note');
    const note: Note = {
      id: localNoteId,
      deckId: primaryDeckId,
      noteTypeId: `nt_anki_${rawNote.mid}`,
      fields,
      fieldUpdatedAt,
      tags: parseAnkiTags(rawNote.tags),
      guid: effectiveGuid,
      createdAt: modMs,
      updatedAt: modMs,
    };
    notes.push(note);
    existingGuids.add(effectiveGuid);

    for (const rc of noteCards) {
      const localDeckId = ankiDeckIdToLocalId.get(rc.did) ?? primaryDeckId;
      cards.push(
        convertAnkiCardToState(rc, localNoteId, localDeckId, orderCursor++, {
          importProgress: options.importProgress,
          startingEase: options.startingEase,
          colCreationSec: options.colCreationSec,
          rolloverHour: options.rolloverHour,
          nowMs: options.nowMs,
        }),
      );
    }
  }

  return { notes, cards, skippedDuplicates, nextNewOrder: orderCursor };
}
