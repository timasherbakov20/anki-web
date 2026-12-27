import {
  SCHEMA_VERSION,
  type CardState,
  type DeckNotesDocument,
  type DeckSrsDocument,
  type MetaDocument,
  type Note,
  type RevlogEntry,
  type RevlogShardDocument,
  type Tombstone,
  type TombstonesDocument,
} from '../schema';
import { getYearMonth } from '../clock';
import {
  DECK_SHARD_MAX_BYTES,
  SYNC_DATA_PREFIX,
  type RepositoryDataSnapshot,
} from './types';

const encoder = new TextEncoder();

export function byteLengthUtf8(text: string): number {
  return encoder.encode(text).byteLength;
}

export interface SerializedFile {
  path: string;
  content: string;
}

/**
 * Разбивает заметки колоды на 1 файл `data/decks/{deckId}.json`
 * либо на шарды `data/decks/{deckId}/p000.json`, `p001.json`, ... при размере > maxBytes (по умолчанию 500 КБ).
 */
export function serializeDeckShards(
  deckId: string,
  notes: Note[],
  updatedAt: number,
  maxBytes = DECK_SHARD_MAX_BYTES,
): SerializedFile[] {
  const sorted = notes.slice().sort((a, b) => a.id.localeCompare(b.id));
  const singleDoc: DeckNotesDocument = {
    schemaVersion: SCHEMA_VERSION,
    deckId,
    notes: sorted,
    updatedAt,
  };
  const singleContent = JSON.stringify(singleDoc, null, 2);
  if (byteLengthUtf8(singleContent) <= maxBytes || sorted.length <= 1) {
    return [{ path: `${SYNC_DATA_PREFIX}/decks/${deckId}.json`, content: singleContent }];
  }

  const chunks: Note[][] = [];
  let current: Note[] = [];

  for (const note of sorted) {
    const candidate = [...current, note];
    const candidateDoc: DeckNotesDocument = {
      schemaVersion: SCHEMA_VERSION,
      deckId,
      notes: candidate,
      updatedAt,
    };
    const size = byteLengthUtf8(JSON.stringify(candidateDoc, null, 2));
    if (current.length > 0 && size > maxBytes) {
      chunks.push(current);
      current = [note];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks.map((part, idx) => {
    const partName = `p${String(idx).padStart(3, '0')}.json`;
    const doc: DeckNotesDocument = {
      schemaVersion: SCHEMA_VERSION,
      deckId,
      notes: part,
      updatedAt,
    };
    return {
      path: `${SYNC_DATA_PREFIX}/decks/${deckId}/${partName}`,
      content: JSON.stringify(doc, null, 2),
    };
  });
}

/**
 * Сериализует весь снимок коллекции в шардированные JSON-файлы репозитория GitHub
 * и возвращает обновлённую карту `meta.shards`.
 */
export function buildSyncFilesMap(
  snapshot: RepositoryDataSnapshot,
  maxDeckBytes = DECK_SHARD_MAX_BYTES,
): { files: Record<string, string>; metaWithShards: MetaDocument } {
  const now = snapshot.meta.updatedAt || Date.now();
  const files: Record<string, string> = {};
  const shards: Record<string, string[]> = {};

  // Группируем заметки и карточки по колодам (включая осиротевшие deckId, если есть)
  const deckIds = new Set<string>(snapshot.meta.decks.map((d) => d.id));
  for (const n of snapshot.notes) deckIds.add(n.deckId);
  for (const c of snapshot.cards) deckIds.add(c.deckId);

  const sortedDeckIds = Array.from(deckIds).sort();

  for (const deckId of sortedDeckIds) {
    const deckNotes = snapshot.notes.filter((n) => n.deckId === deckId);
    const deckShardFiles = serializeDeckShards(deckId, deckNotes, now, maxDeckBytes);
    shards[deckId] = deckShardFiles.map((f) => f.path);
    for (const sf of deckShardFiles) {
      files[sf.path] = sf.content;
    }

    const deckCards = snapshot.cards
      .filter((c) => c.deckId === deckId)
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id));
    const srsDoc: DeckSrsDocument = {
      schemaVersion: SCHEMA_VERSION,
      deckId,
      cards: deckCards,
      updatedAt: now,
    };
    files[`${SYNC_DATA_PREFIX}/srs/${deckId}.json`] = JSON.stringify(srsDoc, null, 2);
  }

  // Revlog шарды YYYY-MM
  const revlogByMonth = new Map<string, RevlogEntry[]>();
  for (const entry of snapshot.revlog) {
    const month = getYearMonth(entry.timestamp);
    const list = revlogByMonth.get(month) ?? [];
    list.push(entry);
    revlogByMonth.set(month, list);
  }
  for (const month of Array.from(revlogByMonth.keys()).sort()) {
    const entries = (revlogByMonth.get(month) ?? [])
      .slice()
      .sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
    const doc: RevlogShardDocument = {
      schemaVersion: SCHEMA_VERSION,
      month,
      entries,
      updatedAt: now,
    };
    files[`${SYNC_DATA_PREFIX}/revlog/${month}.json`] = JSON.stringify(doc, null, 2);
  }

  // Tombstones
  const sortedTombstones = snapshot.tombstones
    .slice()
    .sort((a, b) => a.entity.localeCompare(b.entity) || a.id.localeCompare(b.id));
  const tombsDoc: TombstonesDocument = {
    schemaVersion: SCHEMA_VERSION,
    items: sortedTombstones,
    updatedAt: now,
  };
  files[`${SYNC_DATA_PREFIX}/tombstones.json`] = JSON.stringify(tombsDoc, null, 2);

  // Meta с обновлёнными shards
  const metaWithShards: MetaDocument = {
    ...snapshot.meta,
    schemaVersion: SCHEMA_VERSION,
    shards,
  };
  files[`${SYNC_DATA_PREFIX}/meta.json`] = JSON.stringify(metaWithShards, null, 2);

  return { files, metaWithShards };
}

/**
 * Восстанавливает RepositoryDataSnapshot из карты JSON-файлов `data/**`.
 */
export function parseSyncFilesMap(files: Record<string, string>): RepositoryDataSnapshot {
  const metaRaw = files[`${SYNC_DATA_PREFIX}/meta.json`];
  if (!metaRaw) {
    throw new Error('Отсутствует файл data/meta.json');
  }
  const meta = JSON.parse(metaRaw) as MetaDocument;

  const notesById = new Map<string, Note>();
  const cardsById = new Map<string, CardState>();
  const revlogById = new Map<string, RevlogEntry>();
  const tombstonesByKey = new Map<string, Tombstone>();

  for (const [path, raw] of Object.entries(files)) {
    if (!path.startsWith(`${SYNC_DATA_PREFIX}/`) || !path.endsWith('.json')) continue;
    if (path === `${SYNC_DATA_PREFIX}/meta.json`) continue;

    if (path.startsWith(`${SYNC_DATA_PREFIX}/decks/`)) {
      const doc = JSON.parse(raw) as DeckNotesDocument;
      for (const note of doc.notes ?? []) {
        notesById.set(note.id, note);
      }
    } else if (path.startsWith(`${SYNC_DATA_PREFIX}/srs/`)) {
      const doc = JSON.parse(raw) as DeckSrsDocument;
      for (const card of doc.cards ?? []) {
        cardsById.set(card.id, card);
      }
    } else if (path.startsWith(`${SYNC_DATA_PREFIX}/revlog/`)) {
      const doc = JSON.parse(raw) as RevlogShardDocument;
      for (const entry of doc.entries ?? []) {
        revlogById.set(entry.id, entry);
      }
    } else if (path === `${SYNC_DATA_PREFIX}/tombstones.json`) {
      const doc = JSON.parse(raw) as TombstonesDocument;
      for (const item of doc.items ?? []) {
        const key = `${item.entity}:${item.id}`;
        const prev = tombstonesByKey.get(key);
        if (!prev || item.deletedAt > prev.deletedAt) {
          tombstonesByKey.set(key, item);
        }
      }
    }
  }

  return {
    meta,
    notes: Array.from(notesById.values()),
    cards: Array.from(cardsById.values()),
    revlog: Array.from(revlogById.values()).sort(
      (a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id),
    ),
    tombstones: Array.from(tombstonesByKey.values()),
  };
}

export interface FileDiff {
  changed: SerializedFile[];
  deleted: string[];
}

export function diffFileMaps(
  prevFiles: Record<string, string>,
  nextFiles: Record<string, string>,
): FileDiff {
  const changed: SerializedFile[] = [];
  const deleted: string[] = [];

  for (const [path, content] of Object.entries(nextFiles)) {
    if (prevFiles[path] !== content) {
      changed.push({ path, content });
    }
  }

  for (const path of Object.keys(prevFiles)) {
    if (!(path in nextFiles)) {
      deleted.push(path);
    }
  }

  return { changed, deleted };
}

export function isSyncDataPath(path: string): boolean {
  return path.startsWith(`${SYNC_DATA_PREFIX}/`) && path.endsWith('.json');
}
