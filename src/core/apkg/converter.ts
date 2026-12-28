import { createId } from '../id';
import type { CardState, CardTemplate, Deck, Note, NoteType, NoteTypeKind } from '../schema';
import { createInitialCardState } from '../srs/sm2';
import { extractAllMediaTokens, rewriteMediaTokens, sanitizeApkgHtmlForDarkMode } from './mediaRefs';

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
 * Разбивает поле `flds` Anki (разделитель 0x1f) в Record по именам полей notetype.
 */
export function splitAnkiFields(flds: string, fieldNames: string[]): Record<string, string> {
  const parts = flds.split('\x1f');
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
export function parseAnkiTags(tagsRaw: string): string[] {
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
 * Конвертирует Anki notetype в наш NoteType.
 */
export function convertAnkiNotetype(raw: RawAnkiNotetype, nowMs = Date.now()): NoteType {
  const kind: NoteTypeKind =
    raw.kind === 'cloze'
      ? 'cloze'
      : raw.templates.length >= 2
        ? 'basic_reversed'
        : 'basic';

  const fields = raw.fields.length > 0 ? raw.fields : kind === 'cloze' ? ['Text', 'Extra'] : ['Front', 'Back'];
  const templates: CardTemplate[] =
    raw.templates.length > 0
      ? raw.templates.map((t) => ({
          ordinal: t.ordinal,
          name: t.name || `Карточка ${t.ordinal + 1}`,
          front: t.front || `{{${fields[0]}}}`,
          back: t.back || `{{${fields[1] ?? fields[0]}}}`,
        }))
      : [
          {
            ordinal: 0,
            name: kind === 'cloze' ? 'Cloze' : 'Основная',
            front: kind === 'cloze' ? `{{cloze:${fields[0]}}}` : `{{${fields[0]}}}`,
            back: kind === 'cloze' ? `{{cloze:${fields[0]}}}` : `{{${fields[1] ?? fields[0]}}}`,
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

/**
 * Конвертирует строку карточки Anki в наш `CardState`.
 * Если `importProgress === false`, все карточки стартуют как `new`.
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
  const base = createInitialCardState({
    id: createId('card'),
    noteId: localNoteId,
    deckId: localDeckId,
    templateOrdinal: raw.ord,
    newOrder,
    startingEase: options.startingEase,
    nowMs: options.nowMs,
  });

  if (!options.importProgress) {
    return base;
  }

  const easeFactor =
    raw.factor >= 1300 ? Math.max(1.3, raw.factor / 1000) : options.startingEase;
  const suspended = raw.queue === -1;
  const updatedAt = raw.modSec > 0 ? raw.modSec * 1000 : options.nowMs;

  // Новая карточка
  if (raw.type === 0) {
    return { ...base, suspended, easeFactor, updatedAt };
  }

  // Карточка на обучении / переучивании
  if (raw.type === 1 || raw.type === 3) {
    const learningDueTs =
      raw.queue === 3
        ? (options.colCreationSec + raw.due * 86400) * 1000
        : raw.due > 1_000_000_000
          ? raw.due * 1000
          : options.nowMs;
    return {
      ...base,
      state: raw.type === 3 ? 'relearning' : 'learning',
      newOrder: null,
      learningDueTs,
      reviewDueDay: null,
      stepIndex: 0,
      intervalDays: Math.max(0, raw.ivl),
      easeFactor,
      reps: Math.max(0, raw.reps),
      lapses: Math.max(0, raw.lapses),
      suspended,
      lastReviewTs: raw.reps > 0 ? updatedAt : null,
      updatedAt,
    };
  }

  // Карточка в режиме повторения (type === 2)
  // В Anki due для review — это количество дней от времени создания коллекции (col.crt)
  const dueMs = (options.colCreationSec + raw.due * 86400) * 1000;
  const shiftedMs = dueMs - options.rolloverHour * 3600_000;
  const reviewDueDay = Math.floor(shiftedMs / 86400_000);

  return {
    ...base,
    state: 'review',
    newOrder: null,
    learningDueTs: null,
    reviewDueDay,
    stepIndex: 0,
    intervalDays: Math.max(1, raw.ivl),
    easeFactor,
    reps: Math.max(0, raw.reps),
    lapses: Math.max(0, raw.lapses),
    suspended,
    lastReviewTs: raw.reps > 0 ? updatedAt : null,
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
    if (rawNote.guid && existingGuids.has(rawNote.guid)) {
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
    const modMs = rawNote.modSec > 0 ? rawNote.modSec * 1000 : options.nowMs;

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
      guid: rawNote.guid || undefined,
      createdAt: modMs,
      updatedAt: modMs,
    };
    notes.push(note);
    if (rawNote.guid) existingGuids.add(rawNote.guid);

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
