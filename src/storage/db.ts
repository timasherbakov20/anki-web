import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  DEFAULT_NOTE_TYPES,
  DEFAULT_SETTINGS,
  DEFAULT_SM2_PRESET,
  SCHEMA_VERSION,
  createId,
  getYearMonth,
  type AppSettings,
  type CardState,
  type Deck,
  type DeckNotesDocument,
  type DeckSrsDocument,
  type FullBackupDocument,
  type MediaIndexEntry,
  type MediaQueueItem,
  type MediaQueueStatus,
  type MediaRef,
  type MetaDocument,
  type Note,
  type NoteType,
  type RepositoryDataSnapshot,
  type RevlogEntry,
  type RevlogShardDocument,
  type Sm2Preset,
  type SyncBaseRecord,
  type SyncConfig,
  type SyncConflict,
  type SyncQueueState,
  type Tombstone,
} from '../core';
import { buildDemoSeed } from './seed';

const DB_NAME = 'karta-srs-db';
const DB_VERSION = 3;

export interface ImportCheckpoint {
  id: string;
  fileName: string;
  processedNotes: number;
  totalNotes: number;
  mediaExtracted: number;
  updatedAt: number;
}

interface KartaDbSchema extends DBSchema {
  meta: {
    key: string;
    value: MetaDocument;
  };
  notes: {
    key: string;
    value: Note;
    indexes: { 'by-deck': string };
  };
  cards: {
    key: string;
    value: CardState;
    indexes: { 'by-deck': string; 'by-note': string };
  };
  revlog: {
    key: string;
    value: RevlogEntry;
    indexes: { 'by-study-day': number; 'by-card': string; 'by-deck': string };
  };
  tombstones: {
    key: string;
    value: Tombstone;
  };
  media: {
    key: string;
    value: { ref: MediaRef; blob: Blob };
  };
  syncState: {
    key: string;
    value: unknown;
  };
  media_queue: {
    key: string;
    value: MediaQueueItem;
    indexes: { 'by-status': MediaQueueStatus };
  };
  import_checkpoints: {
    key: string;
    value: ImportCheckpoint;
  };
}

let dbPromise: Promise<IDBPDatabase<KartaDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<KartaDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<KartaDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta');
        }
        if (!db.objectStoreNames.contains('notes')) {
          const store = db.createObjectStore('notes', { keyPath: 'id' });
          store.createIndex('by-deck', 'deckId');
        }
        if (!db.objectStoreNames.contains('cards')) {
          const store = db.createObjectStore('cards', { keyPath: 'id' });
          store.createIndex('by-deck', 'deckId');
          store.createIndex('by-note', 'noteId');
        }
        if (!db.objectStoreNames.contains('revlog')) {
          const store = db.createObjectStore('revlog', { keyPath: 'id' });
          store.createIndex('by-study-day', 'studyDay');
          store.createIndex('by-card', 'cardId');
          store.createIndex('by-deck', 'deckId');
        }
        if (!db.objectStoreNames.contains('tombstones')) {
          db.createObjectStore('tombstones', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('media')) {
          db.createObjectStore('media', { keyPath: 'ref.sha256' });
        }
        if (!db.objectStoreNames.contains('syncState')) {
          db.createObjectStore('syncState');
        }
        if (!db.objectStoreNames.contains('media_queue')) {
          const mq = db.createObjectStore('media_queue', { keyPath: 'sha256' });
          mq.createIndex('by-status', 'status');
        }
        if (!db.objectStoreNames.contains('import_checkpoints')) {
          db.createObjectStore('import_checkpoints', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

export interface SnapshotState {
  meta: MetaDocument;
  notes: Note[];
  cards: CardState[];
  revlog: RevlogEntry[];
  tombstones: Tombstone[];
}

export async function loadOrSeedCollection(): Promise<SnapshotState> {
  const db = await getDb();
  const existingMeta = await db.get('meta', 'current');

  if (!existingMeta) {
    const seed = buildDemoSeed();
    const meta: MetaDocument = {
      schemaVersion: SCHEMA_VERSION,
      collectionId: createId('col'),
      isDemoSeed: true,
      decks: seed.decks,
      noteTypes: seed.noteTypes,
      presets: seed.presets,
      pinnedDeckIds: seed.pinnedDeckIds,
      settings: seed.settings,
      updatedAt: seed.metaUpdatedAt,
    };

    const tx = db.transaction(['meta', 'notes', 'cards', 'revlog', 'tombstones'], 'readwrite');
    await tx.objectStore('meta').put(meta, 'current');
    for (const note of seed.notes) {
      await tx.objectStore('notes').put(note);
    }
    for (const card of seed.cards) {
      await tx.objectStore('cards').put(card);
    }
    for (const entry of seed.revlog) {
      await tx.objectStore('revlog').put(entry);
    }
    for (const t of seed.tombstones) {
      await tx.objectStore('tombstones').put(t);
    }
    await tx.done;

    return {
      meta,
      notes: seed.notes,
      cards: seed.cards,
      revlog: seed.revlog,
      tombstones: seed.tombstones,
    };
  }

  const [notes, cards, revlog, tombstones] = await Promise.all([
    db.getAll('notes'),
    db.getAll('cards'),
    db.getAll('revlog'),
    db.getAll('tombstones'),
  ]);

  return {
    meta: normalizeMeta(existingMeta),
    notes,
    cards,
    revlog,
    tombstones,
  };
}

function normalizeMeta(meta: MetaDocument): MetaDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    collectionId: meta.collectionId || createId('col'),
    isDemoSeed: meta.isDemoSeed ?? false,
    shards: meta.shards ?? {},
    ...(meta.mediaIndex ? { mediaIndex: meta.mediaIndex } : {}),
    decks: meta.decks ?? [],
    noteTypes: meta.noteTypes?.length ? meta.noteTypes : DEFAULT_NOTE_TYPES,
    presets: meta.presets?.length ? meta.presets : [DEFAULT_SM2_PRESET],
    pinnedDeckIds: meta.pinnedDeckIds ?? [],
    settings: { ...DEFAULT_SETTINGS, ...(meta.settings ?? {}) },
    updatedAt: meta.updatedAt ?? Date.now(),
  };
}

export async function saveMeta(meta: MetaDocument): Promise<void> {
  const db = await getDb();
  await db.put('meta', { ...meta, schemaVersion: SCHEMA_VERSION, updatedAt: Date.now() }, 'current');
}

export async function saveNoteAndCards(
  note: Note,
  cardsToPut: CardState[],
  removedCardIds: string[] = [],
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['notes', 'cards', 'tombstones'], 'readwrite');
  await tx.objectStore('notes').put(note);
  for (const card of cardsToPut) {
    await tx.objectStore('cards').put(card);
  }
  const now = Date.now();
  for (const cid of removedCardIds) {
    await tx.objectStore('cards').delete(cid);
    await tx.objectStore('tombstones').put({ entity: 'card', id: cid, deletedAt: now });
  }
  await tx.done;
}

export async function deleteNoteAndCards(noteId: string, cardIds: string[]): Promise<Tombstone[]> {
  const db = await getDb();
  const now = Date.now();
  const tombstones: Tombstone[] = [
    { entity: 'note', id: noteId, deletedAt: now },
    ...cardIds.map((id) => ({ entity: 'card' as const, id, deletedAt: now })),
  ];
  const tx = db.transaction(['notes', 'cards', 'tombstones'], 'readwrite');
  await tx.objectStore('notes').delete(noteId);
  for (const cid of cardIds) {
    await tx.objectStore('cards').delete(cid);
  }
  for (const t of tombstones) {
    await tx.objectStore('tombstones').put(t);
  }
  await tx.done;
  return tombstones;
}

export async function commitReview(
  nextCard: CardState,
  buriedSiblings: CardState[],
  revlogEntry: RevlogEntry,
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['cards', 'revlog'], 'readwrite');
  await tx.objectStore('cards').put(nextCard);
  for (const sib of buriedSiblings) {
    await tx.objectStore('cards').put(sib);
  }
  await tx.objectStore('revlog').put(revlogEntry);
  await tx.done;
}

export async function putCards(cards: CardState[]): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('cards', 'readwrite');
  for (const card of cards) {
    await tx.objectStore('cards').put(card);
  }
  await tx.done;
}

export async function revertUndo(
  cardBefore: CardState,
  buriedSiblingsBefore: CardState[],
  revlogId: string | null,
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['cards', 'revlog'], 'readwrite');
  await tx.objectStore('cards').put(cardBefore);
  for (const sib of buriedSiblingsBefore) {
    await tx.objectStore('cards').put(sib);
  }
  if (revlogId) {
    await tx.objectStore('revlog').delete(revlogId);
  }
  await tx.done;
}

export async function saveDeckAndMeta(
  decks: Deck[],
  pinnedDeckIds: string[],
  meta: MetaDocument,
): Promise<MetaDocument> {
  const nextMeta: MetaDocument = {
    ...meta,
    decks,
    pinnedDeckIds,
    updatedAt: Date.now(),
  };
  await saveMeta(nextMeta);
  return nextMeta;
}

export async function updateSettingsInDb(
  meta: MetaDocument,
  settings: AppSettings,
): Promise<MetaDocument> {
  const nextMeta: MetaDocument = {
    ...meta,
    settings: { ...settings, updatedAt: Date.now() },
    updatedAt: Date.now(),
  };
  await saveMeta(nextMeta);
  return nextMeta;
}

export async function updatePresetInDb(
  meta: MetaDocument,
  preset: Sm2Preset,
): Promise<MetaDocument> {
  const exists = meta.presets.some((p) => p.id === preset.id);
  const presets = exists
    ? meta.presets.map((p) => (p.id === preset.id ? { ...preset, updatedAt: Date.now() } : p))
    : [...meta.presets, { ...preset, updatedAt: Date.now() }];
  const nextMeta: MetaDocument = { ...meta, presets, updatedAt: Date.now() };
  await saveMeta(nextMeta);
  return nextMeta;
}

export async function deleteDeckCascade(
  meta: MetaDocument,
  deckIdsToDelete: Set<string>,
  notesToDelete: string[],
  cardsToDelete: string[],
): Promise<MetaDocument> {
  const db = await getDb();
  const now = Date.now();
  const nextMeta: MetaDocument = {
    ...meta,
    decks: meta.decks.filter((d) => !deckIdsToDelete.has(d.id)),
    pinnedDeckIds: meta.pinnedDeckIds.filter((id) => !deckIdsToDelete.has(id)),
    updatedAt: now,
  };

  const tx = db.transaction(['meta', 'notes', 'cards', 'tombstones'], 'readwrite');
  await tx.objectStore('meta').put(nextMeta, 'current');
  for (const id of deckIdsToDelete) {
    await tx.objectStore('tombstones').put({ entity: 'deck', id, deletedAt: now });
  }
  for (const nid of notesToDelete) {
    await tx.objectStore('notes').delete(nid);
    await tx.objectStore('tombstones').put({ entity: 'note', id: nid, deletedAt: now });
  }
  for (const cid of cardsToDelete) {
    await tx.objectStore('cards').delete(cid);
    await tx.objectStore('tombstones').put({ entity: 'card', id: cid, deletedAt: now });
  }
  await tx.done;
  return nextMeta;
}

// === Экспорт и импорт шардированного JSON v1 ===

export async function exportFullBackup(): Promise<FullBackupDocument> {
  const data = await loadOrSeedCollection();
  const now = Date.now();

  const decksMap: Record<string, DeckNotesDocument> = {};
  for (const deck of data.meta.decks) {
    decksMap[deck.id] = {
      schemaVersion: SCHEMA_VERSION,
      deckId: deck.id,
      notes: data.notes.filter((n) => n.deckId === deck.id),
      updatedAt: now,
    };
  }

  const srsMap: Record<string, DeckSrsDocument> = {};
  for (const deck of data.meta.decks) {
    srsMap[deck.id] = {
      schemaVersion: SCHEMA_VERSION,
      deckId: deck.id,
      cards: data.cards.filter((c) => c.deckId === deck.id),
      updatedAt: now,
    };
  }

  const revlogMap: Record<string, RevlogShardDocument> = {};
  for (const entry of data.revlog) {
    const month = getYearMonth(entry.timestamp);
    if (!revlogMap[month]) {
      revlogMap[month] = {
        schemaVersion: SCHEMA_VERSION,
        month,
        entries: [],
        updatedAt: now,
      };
    }
    revlogMap[month].entries.push(entry);
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now,
    meta: data.meta,
    decks: decksMap,
    srs: srsMap,
    revlog: revlogMap,
    tombstones: {
      schemaVersion: SCHEMA_VERSION,
      items: data.tombstones,
      updatedAt: now,
    },
  };
}

export async function importFullBackup(backup: FullBackupDocument): Promise<SnapshotState> {
  if (!backup || backup.schemaVersion !== SCHEMA_VERSION || !backup.meta) {
    throw new Error('Неподдерживаемый формат или версия схемы бэкапа (ожидается schemaVersion: 1).');
  }

  const meta = normalizeMeta(backup.meta);
  const notes = Object.values(backup.decks ?? {}).flatMap((d) => d.notes ?? []);
  const cards = Object.values(backup.srs ?? {}).flatMap((s) => s.cards ?? []);
  const revlog = Object.values(backup.revlog ?? {}).flatMap((r) => r.entries ?? []);
  const tombstones = backup.tombstones?.items ?? [];

  const db = await getDb();
  const tx = db.transaction(['meta', 'notes', 'cards', 'revlog', 'tombstones'], 'readwrite');
  await tx.objectStore('notes').clear();
  await tx.objectStore('cards').clear();
  await tx.objectStore('revlog').clear();
  await tx.objectStore('tombstones').clear();

  await tx.objectStore('meta').put(meta, 'current');
  for (const n of notes) await tx.objectStore('notes').put(n);
  for (const c of cards) await tx.objectStore('cards').put(c);
  for (const r of revlog) await tx.objectStore('revlog').put(r);
  for (const t of tombstones) await tx.objectStore('tombstones').put(t);
  await tx.done;

  return { meta, notes, cards, revlog, tombstones };
}

export async function resetToDemoCollection(): Promise<SnapshotState> {
  const db = await getDb();
  const tx = db.transaction(['meta', 'notes', 'cards', 'revlog', 'tombstones'], 'readwrite');
  await tx.objectStore('meta').clear();
  await tx.objectStore('notes').clear();
  await tx.objectStore('cards').clear();
  await tx.objectStore('revlog').clear();
  await tx.objectStore('tombstones').clear();
  await tx.done;
  return loadOrSeedCollection();
}

// === Хранилище медиафайлов (задел для Этапа 3: SHA-256 дедупликация) ===

export async function saveMediaBlob(ref: MediaRef, blob: Blob): Promise<void> {
  const db = await getDb();
  await db.put('media', { ref, blob });
}

export async function getMediaBlob(sha256: string): Promise<Blob | null> {
  const db = await getDb();
  const record = await db.get('media', sha256);
  return record ? record.blob : null;
}

export function getNoteTypeMap(noteTypes: NoteType[]): Map<string, NoteType> {
  return new Map(noteTypes.map((nt) => [nt.id, nt]));
}

// === Хранилище локального состояния синхронизации (токен НИКОГДА не экспортируется) ===

export async function replaceEntireSnapshot(snapshot: RepositoryDataSnapshot): Promise<SnapshotState> {
  const meta = normalizeMeta(snapshot.meta);
  const db = await getDb();
  const tx = db.transaction(['meta', 'notes', 'cards', 'revlog', 'tombstones'], 'readwrite');
  await tx.objectStore('notes').clear();
  await tx.objectStore('cards').clear();
  await tx.objectStore('revlog').clear();
  await tx.objectStore('tombstones').clear();

  await tx.objectStore('meta').put(meta, 'current');
  for (const n of snapshot.notes) await tx.objectStore('notes').put(n);
  for (const c of snapshot.cards) await tx.objectStore('cards').put(c);
  for (const r of snapshot.revlog) await tx.objectStore('revlog').put(r);
  for (const t of snapshot.tombstones) await tx.objectStore('tombstones').put(t);
  await tx.done;

  return {
    meta,
    notes: snapshot.notes,
    cards: snapshot.cards,
    revlog: snapshot.revlog,
    tombstones: snapshot.tombstones,
  };
}

export async function loadSyncConfig(): Promise<SyncConfig | null> {
  const db = await getDb();
  const data = (await db.get('syncState', 'config')) as SyncConfig | undefined;
  return data ?? null;
}

export async function saveSyncConfig(config: SyncConfig): Promise<void> {
  const db = await getDb();
  await db.put('syncState', config, 'config');
}

export async function loadSyncBase(): Promise<SyncBaseRecord | null> {
  const db = await getDb();
  const data = (await db.get('syncState', 'base')) as SyncBaseRecord | undefined;
  return data ?? null;
}

export async function saveSyncBase(base: SyncBaseRecord | null): Promise<void> {
  const db = await getDb();
  if (base === null) {
    await db.delete('syncState', 'base');
  } else {
    await db.put('syncState', base, 'base');
  }
}

export async function loadSyncConflicts(): Promise<SyncConflict[]> {
  const db = await getDb();
  const data = (await db.get('syncState', 'conflicts')) as SyncConflict[] | undefined;
  return data ?? [];
}

export async function saveSyncConflicts(conflicts: SyncConflict[]): Promise<void> {
  const db = await getDb();
  await db.put('syncState', conflicts, 'conflicts');
}

export async function loadSyncQueue(): Promise<SyncQueueState> {
  const db = await getDb();
  const data = (await db.get('syncState', 'queue')) as SyncQueueState | undefined;
  return data ?? { pendingChanges: 0, lastDirtyAt: null };
}

export async function saveSyncQueue(queue: SyncQueueState): Promise<void> {
  const db = await getDb();
  await db.put('syncState', queue, 'queue');
}

export async function savePreSyncBackup(snapshot: RepositoryDataSnapshot): Promise<void> {
  const db = await getDb();
  await db.put(
    'syncState',
    { savedAt: Date.now(), snapshot },
    'backup_pre_sync',
  );
}

export async function loadPreSyncBackup(): Promise<{
  savedAt: number;
  snapshot: RepositoryDataSnapshot;
} | null> {
  const db = await getDb();
  const data = (await db.get('syncState', 'backup_pre_sync')) as
    | { savedAt: number; snapshot: RepositoryDataSnapshot }
    | undefined;
  return data ?? null;
}

export async function clearSyncState(): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('syncState', 'readwrite');
  await tx.objectStore('syncState').delete('config');
  await tx.objectStore('syncState').delete('base');
  await tx.objectStore('syncState').delete('conflicts');
  await tx.objectStore('syncState').delete('queue');
  await tx.done;
}

// === Этап 3.1: Пакетный импорт .apkg, media_queue и чекпоинты ===

export async function saveApkgImportBatch(input: {
  meta: MetaDocument;
  notes: Note[];
  cards: CardState[];
}): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['meta', 'notes', 'cards'], 'readwrite');
  await tx.objectStore('meta').put(
    { ...input.meta, schemaVersion: SCHEMA_VERSION, updatedAt: Date.now() },
    'current',
  );
  const noteStore = tx.objectStore('notes');
  for (const note of input.notes) {
    await noteStore.put(note);
  }
  const cardStore = tx.objectStore('cards');
  for (const card of input.cards) {
    await cardStore.put(card);
  }
  await tx.done;
}

export async function hasMediaBlob(sha256: string): Promise<boolean> {
  const db = await getDb();
  const key = await db.getKey('media', sha256);
  return key !== undefined;
}

export async function getMediaRecord(
  sha256: string,
): Promise<{ ref: MediaRef; blob: Blob } | null> {
  const db = await getDb();
  const rec = await db.get('media', sha256);
  return rec ?? null;
}

export async function saveMediaWithQueue(
  entry: MediaIndexEntry,
  blob: Blob,
  enqueueUpload: boolean,
): Promise<boolean> {
  const db = await getDb();
  const existing = await db.getKey('media', entry.sha256);
  const tx = db.transaction(['media', 'media_queue'], 'readwrite');

  if (existing === undefined) {
    const ref: MediaRef = {
      sha256: entry.sha256,
      path: entry.path,
      mimeType: entry.mimeType,
      size: entry.size,
      originalName: entry.originalNames[0] ?? `${entry.sha256}.${entry.ext}`,
      createdAt: entry.createdAt,
    };
    await tx.objectStore('media').put({ ref, blob });
  }

  let queued = false;
  if (enqueueUpload) {
    const existingQueue = await tx.objectStore('media_queue').get(entry.sha256);
    if (!existingQueue) {
      const item: MediaQueueItem = {
        sha256: entry.sha256,
        path: entry.path,
        ext: entry.ext,
        mimeType: entry.mimeType,
        size: entry.size,
        status: 'pending',
        retries: 0,
        lastError: null,
        updatedAt: Date.now(),
      };
      await tx.objectStore('media_queue').put(item);
      queued = true;
    }
  }
  await tx.done;
  return queued;
}

export async function loadMediaQueue(): Promise<MediaQueueItem[]> {
  const db = await getDb();
  return db.getAll('media_queue');
}

export async function updateMediaQueueItems(items: MediaQueueItem[]): Promise<void> {
  if (items.length === 0) return;
  const db = await getDb();
  const tx = db.transaction('media_queue', 'readwrite');
  const store = tx.objectStore('media_queue');
  for (const item of items) {
    await store.put(item);
  }
  await tx.done;
}

export async function clearCommittedMediaQueue(): Promise<void> {
  const db = await getDb();
  const committed = await db.getAllKeysFromIndex('media_queue', 'by-status', 'committed');
  if (committed.length === 0) return;
  const tx = db.transaction('media_queue', 'readwrite');
  for (const key of committed) {
    await tx.objectStore('media_queue').delete(key);
  }
  await tx.done;
}

export async function getLocalMediaTotalBytes(): Promise<number> {
  const db = await getDb();
  const all = await db.getAll('media');
  return all.reduce((sum, r) => sum + (r.ref.size || r.blob.size || 0), 0);
}

export async function saveImportCheckpoint(cp: ImportCheckpoint): Promise<void> {
  const db = await getDb();
  await db.put('import_checkpoints', cp);
}

export async function deleteImportCheckpoint(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('import_checkpoints', id);
}

export async function loadLatestImportCheckpoint(): Promise<ImportCheckpoint | null> {
  const db = await getDb();
  const all = await db.getAll('import_checkpoints');
  if (all.length === 0) return null;
  all.sort((a, b) => b.updatedAt - a.updatedAt);
  return all[0];
}

// === Этап 3.3: Локальный TTL-кэш внешних каталогов (поиск GitHub и деревья файлов) ===

interface ExternalCacheEntry<T> {
  value: T;
  expiresAt: number;
  cachedAt: number;
}

export async function getExternalCache<T>(key: string): Promise<T | null> {
  try {
    const db = await getDb();
    const record = (await db.get('syncState', `ext_cache:${key}`)) as
      | ExternalCacheEntry<T>
      | undefined;
    if (!record) return null;
    if (Date.now() > record.expiresAt) {
      await db.delete('syncState', `ext_cache:${key}`);
      return null;
    }
    return record.value;
  } catch {
    return null;
  }
}

export async function setExternalCache<T>(
  key: string,
  value: T,
  ttlMs = 25 * 60 * 1000,
): Promise<void> {
  try {
    const db = await getDb();
    const now = Date.now();
    const entry: ExternalCacheEntry<T> = {
      value,
      cachedAt: now,
      expiresAt: now + ttlMs,
    };
    await db.put('syncState', entry, `ext_cache:${key}`);
  } catch {
    // Кэш опционален — не блокируем работу при ошибке квоты
  }
}

// === Диагностический журнал ошибок (последние 50 записей, секреты маскируются до сохранения) ===

export async function loadDiagnosticLogs<T>(): Promise<T[]> {
  try {
    const db = await getDb();
    const raw = (await db.get('syncState', 'diag_logs')) as T[] | undefined;
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export async function saveDiagnosticLogs<T>(entries: T[]): Promise<void> {
  try {
    const db = await getDb();
    await db.put('syncState', entries, 'diag_logs');
  } catch {
    // Не падаем при ошибке квоты
  }
}

export async function clearDiagnosticLogs(): Promise<void> {
  try {
    const db = await getDb();
    await db.delete('syncState', 'diag_logs');
  } catch {
    // ignore
  }
}

// === Откат частично записанного импорта .apkg (защита от полуразбитых колод при отмене/ошибке) ===

export async function rollbackApkgImportRecords(input: {
  meta: MetaDocument;
  noteIds: string[];
  cardIds: string[];
  checkpointId?: string;
}): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['meta', 'notes', 'cards', 'import_checkpoints'], 'readwrite');
  await tx.objectStore('meta').put(
    { ...input.meta, schemaVersion: SCHEMA_VERSION, updatedAt: Date.now() },
    'current',
  );
  const noteStore = tx.objectStore('notes');
  for (const nid of input.noteIds) {
    await noteStore.delete(nid);
  }
  const cardStore = tx.objectStore('cards');
  for (const cid of input.cardIds) {
    await cardStore.delete(cid);
  }
  if (input.checkpointId) {
    await tx.objectStore('import_checkpoints').delete(input.checkpointId);
  }
  await tx.done;
}
