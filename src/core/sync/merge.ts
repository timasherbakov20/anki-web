import type {
  CardState,
  Deck,
  MetaDocument,
  Note,
  NoteType,
  RevlogEntry,
  Sm2Preset,
  Tombstone,
} from '../schema';
import type {
  MergeResult,
  MergeSummary,
  RepositoryDataSnapshot,
  SyncConflict,
} from './types';

function tombstoneKey(entity: Tombstone['entity'], id: string): string {
  return `${entity}:${id}`;
}

function getNoteMaxTimestamp(note: Note): number {
  const fieldTs = Object.values(note.fieldUpdatedAt ?? {});
  return Math.max(note.updatedAt ?? 0, ...fieldTs);
}

function getNoteLabel(note: Note): string {
  const first =
    note.fields.Front ?? note.fields.Text ?? Object.values(note.fields)[0] ?? note.id;
  const clean = first.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean || note.id;
}

/**
 * Объединяет множества revlog по entry.id с детерминированной сортировкой по timestamp (reviewedAt).
 * Ни одно повторение не теряется.
 */
export function mergeRevlogEntries(
  local: RevlogEntry[],
  remote: RevlogEntry[],
): { entries: RevlogEntry[]; addedFromRemote: number } {
  const localIds = new Set(local.map((e) => e.id));
  const byId = new Map<string, RevlogEntry>();

  for (const e of local) byId.set(e.id, e);
  let addedFromRemote = 0;
  for (const e of remote) {
    if (!byId.has(e.id)) {
      byId.set(e.id, e);
      if (!localIds.has(e.id)) addedFromRemote++;
    }
  }

  const entries = Array.from(byId.values()).sort(
    (a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id),
  );
  return { entries, addedFromRemote };
}

/**
 * Объединяет tombstones, сохраняя самый свежий deletedAt для каждой сущности.
 */
export function mergeTombstones(local: Tombstone[], remote: Tombstone[]): Tombstone[] {
  const map = new Map<string, Tombstone>();
  for (const t of [...local, ...remote]) {
    const key = tombstoneKey(t.entity, t.id);
    const prev = map.get(key);
    if (!prev || t.deletedAt > prev.deletedAt) {
      map.set(key, t);
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => a.entity.localeCompare(b.entity) || a.id.localeCompare(b.id),
  );
}

function getLatestTombstoneMap(tombstones: Tombstone[]): Map<string, Tombstone> {
  const map = new Map<string, Tombstone>();
  for (const t of tombstones) {
    const key = tombstoneKey(t.entity, t.id);
    const prev = map.get(key);
    if (!prev || t.deletedAt > prev.deletedAt) {
      map.set(key, t);
    }
  }
  return map;
}

/**
 * 3-way слияние списка тегов (сохраняет независимые добавления и удаления относительно base).
 */
export function mergeStringSetThreeWay(
  base: string[] | undefined,
  local: string[],
  remote: string[],
): string[] {
  const baseSet = new Set(base ?? []);
  const localSet = new Set(local);
  const remoteSet = new Set(remote);
  const all = new Set([...baseSet, ...localSet, ...remoteSet]);
  const result: string[] = [];

  for (const item of all) {
    const inB = baseSet.has(item);
    const inL = localSet.has(item);
    const inR = remoteSet.has(item);

    if (!base) {
      if (inL || inR) result.push(item);
      continue;
    }

    if (inL && inR) {
      result.push(item);
    } else if (inL && !inB) {
      result.push(item); // добавлен локально
    } else if (inR && !inB) {
      result.push(item); // добавлен на сервере
    }
    // если был в base и удалён одной из сторон — не добавляем
  }

  return result;
}

/**
 * 3-way слияние заметок по отдельным полям через `fieldUpdatedAt` + слияние тегов + обработка tombstones.
 */
export function mergeNotesThreeWay(
  baseNotes: Note[],
  localNotes: Note[],
  remoteNotes: Note[],
  tombstones: Tombstone[],
  nowMs = Date.now(),
): {
  notes: Note[];
  conflicts: SyncConflict[];
  notesMerged: number;
  notesAddedRemote: number;
  notesDeleted: number;
} {
  const baseMap = new Map(baseNotes.map((n) => [n.id, n]));
  const localMap = new Map(localNotes.map((n) => [n.id, n]));
  const remoteMap = new Map(remoteNotes.map((n) => [n.id, n]));
  const tombMap = getLatestTombstoneMap(tombstones);

  const allIds = new Set([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()]);
  const result: Note[] = [];
  const conflicts: SyncConflict[] = [];
  let notesMerged = 0;
  let notesAddedRemote = 0;
  let notesDeleted = 0;

  for (const id of allIds) {
    const b = baseMap.get(id);
    const l = localMap.get(id);
    const r = remoteMap.get(id);
    const tomb = tombMap.get(tombstoneKey('note', id));

    // Обработка мягкого удаления
    if (tomb) {
      const lTs = l ? getNoteMaxTimestamp(l) : 0;
      const rTs = r ? getNoteMaxTimestamp(r) : 0;
      const maxEditTs = Math.max(lTs, rTs);

      // Если после удаления заметку редактировали на другом устройстве — конфликт на ручное подтверждение
      if (l && !r && lTs > tomb.deletedAt) {
        conflicts.push({
          id: `conflict_del_${id}`,
          kind: 'note_delete_vs_edit',
          noteId: id,
          deckId: l.deckId,
          label: getNoteLabel(l),
          localValue: JSON.stringify(l.fields),
          remoteValue: undefined,
          localUpdatedAt: lTs,
          remoteUpdatedAt: tomb.deletedAt,
          localNote: l,
          remoteNote: undefined,
          createdAt: nowMs,
        });
        result.push(l);
        continue;
      }

      if (r && !l && rTs > tomb.deletedAt) {
        conflicts.push({
          id: `conflict_del_${id}`,
          kind: 'note_delete_vs_edit',
          noteId: id,
          deckId: r.deckId,
          label: getNoteLabel(r),
          localValue: undefined,
          remoteValue: JSON.stringify(r.fields),
          localUpdatedAt: tomb.deletedAt,
          remoteUpdatedAt: rTs,
          localNote: undefined,
          remoteNote: r,
          createdAt: nowMs,
        });
        result.push(r);
        continue;
      }

      if (tomb.deletedAt >= maxEditTs) {
        notesDeleted++;
        continue;
      }
    }

    // Присутствует только на одной стороне
    if (l && !r) {
      result.push(l);
      continue;
    }
    if (!l && r) {
      result.push(r);
      notesAddedRemote++;
      continue;
    }
    if (!l || !r) continue;

    // Есть и локально, и на сервере — сливаем по полям
    const fieldKeys = new Set([
      ...Object.keys(b?.fields ?? {}),
      ...Object.keys(l.fields),
      ...Object.keys(r.fields),
    ]);

    const mergedFields: Record<string, string> = {};
    const mergedFieldUpdatedAt: Record<string, number> = {};
    let hadFieldConflict = false;
    let tookRemoteField = false;

    for (const key of fieldKeys) {
      const bv = b?.fields[key];
      const lv = l.fields[key] ?? '';
      const rv = r.fields[key] ?? '';
      const lft = l.fieldUpdatedAt?.[key] ?? l.updatedAt ?? 0;
      const rft = r.fieldUpdatedAt?.[key] ?? r.updatedAt ?? 0;

      if (lv === rv) {
        mergedFields[key] = lv;
        mergedFieldUpdatedAt[key] = Math.max(lft, rft);
        continue;
      }

      const lChanged = b ? lv !== (bv ?? '') : true;
      const rChanged = b ? rv !== (bv ?? '') : true;

      if (lChanged && !rChanged) {
        mergedFields[key] = lv;
        mergedFieldUpdatedAt[key] = lft;
      } else if (!lChanged && rChanged) {
        mergedFields[key] = rv;
        mergedFieldUpdatedAt[key] = rft;
        tookRemoteField = true;
      } else {
        // Обе стороны изменили одно и то же поле по-разному -> в conflictQueue!
        hadFieldConflict = true;
        mergedFields[key] = lv; // временно сохраняем локальное, пока пользователь не решит
        mergedFieldUpdatedAt[key] = Math.max(lft, rft);
        conflicts.push({
          id: `conflict_field_${id}_${key}`,
          kind: 'note_field',
          noteId: id,
          deckId: l.deckId,
          field: key,
          label: getNoteLabel(l),
          baseValue: bv,
          localValue: lv,
          remoteValue: rv,
          localUpdatedAt: lft,
          remoteUpdatedAt: rft,
          localNote: l,
          remoteNote: r,
          createdAt: nowMs,
        });
      }
    }

    const mergedTags = mergeStringSetThreeWay(b?.tags, l.tags, r.tags);
    const useRemoteMeta = r.updatedAt > l.updatedAt;
    const deckId =
      b && l.deckId !== b.deckId && r.deckId === b.deckId
        ? l.deckId
        : b && r.deckId !== b.deckId && l.deckId === b.deckId
          ? r.deckId
          : useRemoteMeta
            ? r.deckId
            : l.deckId;

    const noteTypeId =
      b && l.noteTypeId !== b.noteTypeId && r.noteTypeId === b.noteTypeId
        ? l.noteTypeId
        : b && r.noteTypeId !== b.noteTypeId && l.noteTypeId === b.noteTypeId
          ? r.noteTypeId
          : useRemoteMeta
            ? r.noteTypeId
            : l.noteTypeId;

    if (tookRemoteField || hadFieldConflict) {
      notesMerged++;
    }

    result.push({
      id,
      deckId,
      noteTypeId,
      fields: mergedFields,
      fieldUpdatedAt: mergedFieldUpdatedAt,
      tags: mergedTags,
      ...(l.guid || r.guid ? { guid: l.guid ?? r.guid } : {}),
      createdAt: Math.min(l.createdAt, r.createdAt),
      updatedAt: Math.max(l.updatedAt, r.updatedAt),
    });
  }

  return { notes: result, conflicts, notesMerged, notesAddedRemote, notesDeleted };
}

/**
 * 3-way слияние CardState (SRS):
 * если карточку повторяли на двух устройствах в офлайне — побеждает более свежий lastReviewTs
 * (при этом обе записи остаются в revlog).
 */
export function mergeCardStatesThreeWay(
  baseCards: CardState[],
  localCards: CardState[],
  remoteCards: CardState[],
  tombstones: Tombstone[],
  activeNoteIds: Set<string>,
): { cards: CardState[]; dualReviewedCount: number } {
  const baseMap = new Map(baseCards.map((c) => [c.id, c]));
  const localMap = new Map(localCards.map((c) => [c.id, c]));
  const remoteMap = new Map(remoteCards.map((c) => [c.id, c]));
  const tombMap = getLatestTombstoneMap(tombstones);

  const allIds = new Set([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()]);
  const result: CardState[] = [];
  let dualReviewedCount = 0;

  for (const id of allIds) {
    const b = baseMap.get(id);
    const l = localMap.get(id);
    const r = remoteMap.get(id);
    const tomb = tombMap.get(tombstoneKey('card', id));
    const maxUpdated = Math.max(l?.updatedAt ?? 0, r?.updatedAt ?? 0);

    if (tomb && tomb.deletedAt >= maxUpdated) {
      continue;
    }

    const chosen = l && !r ? l : !l && r ? r : null;
    if (chosen) {
      if (activeNoteIds.has(chosen.noteId)) {
        result.push(chosen);
      }
      continue;
    }
    if (!l || !r) continue;
    if (!activeNoteIds.has(l.noteId)) continue;

    const lRev = l.lastReviewTs ?? 0;
    const rRev = r.lastReviewTs ?? 0;
    const bRev = b?.lastReviewTs ?? 0;

    const lReviewed = lRev > bRev && lRev > 0;
    const rReviewed = rRev > bRev && rRev > 0;
    const bothOfflineReviewed = lReviewed && rReviewed && lRev !== rRev;

    if (bothOfflineReviewed) {
      dualReviewedCount++;
    }

    let winner: CardState;
    if (rRev !== lRev) {
      winner = rRev > lRev ? r : l;
    } else if (r.reps !== l.reps) {
      winner = r.reps > l.reps ? r : l;
    } else {
      winner = r.updatedAt >= l.updatedAt ? r : l;
    }

    // Если suspend/bury меняли позже последнего повторения — сохраняем самое свежее значение
    const metaWinner = r.updatedAt > l.updatedAt ? r : l;
    result.push({
      ...winner,
      suspended: metaWinner.suspended,
      buriedUntilDay: metaWinner.buriedUntilDay,
      deckId: metaWinner.deckId,
      updatedAt: Math.max(l.updatedAt, r.updatedAt),
    });
  }

  return { cards: result, dualReviewedCount };
}

function mergeByUpdatedAtWithTombstones<T extends { id: string; updatedAt: number }>(
  entity: Tombstone['entity'],
  localItems: T[],
  remoteItems: T[],
  tombMap: Map<string, Tombstone>,
): T[] {
  const map = new Map<string, T>();
  for (const item of localItems) map.set(item.id, item);
  for (const item of remoteItems) {
    const prev = map.get(item.id);
    if (!prev || item.updatedAt > prev.updatedAt) {
      map.set(item.id, item);
    }
  }
  const result: T[] = [];
  for (const item of map.values()) {
    const tomb = tombMap.get(tombstoneKey(entity, item.id));
    if (tomb && tomb.deletedAt >= item.updatedAt) continue;
    result.push(item);
  }
  return result;
}

export function mergeMetaThreeWay(
  base: MetaDocument | null,
  local: MetaDocument,
  remote: MetaDocument,
  tombstones: Tombstone[],
): MetaDocument {
  const tombMap = getLatestTombstoneMap(tombstones);

  const decks = mergeByUpdatedAtWithTombstones<Deck>('deck', local.decks, remote.decks, tombMap)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));

  const validDeckIds = new Set(decks.map((d) => d.id));
  const noteTypes = mergeByUpdatedAtWithTombstones<NoteType>(
    'noteType',
    local.noteTypes,
    remote.noteTypes,
    tombMap,
  );
  const presets = mergeByUpdatedAtWithTombstones<Sm2Preset>(
    'preset',
    local.presets,
    remote.presets,
    tombMap,
  );

  const pinnedDeckIds = mergeStringSetThreeWay(
    base?.pinnedDeckIds,
    local.pinnedDeckIds,
    remote.pinnedDeckIds,
  ).filter((id) => validDeckIds.has(id));

  const settings =
    (remote.settings?.updatedAt ?? 0) > (local.settings?.updatedAt ?? 0)
      ? remote.settings
      : local.settings;

  const mergedMediaIndex: NonNullable<MetaDocument['mediaIndex']> = {
    ...(local.mediaIndex ?? {}),
  };
  for (const [sha, entry] of Object.entries(remote.mediaIndex ?? {})) {
    const prev = mergedMediaIndex[sha];
    if (!prev) {
      mergedMediaIndex[sha] = {
        ...entry,
        originalNames: (entry.originalNames ?? []).slice(0, 5),
      };
    } else {
      mergedMediaIndex[sha] = {
        ...prev,
        originalNames: Array.from(
          new Set([...(prev.originalNames ?? []), ...(entry.originalNames ?? [])]),
        ).slice(0, 5),
        createdAt: Math.min(prev.createdAt ?? entry.createdAt, entry.createdAt),
      };
    }
  }

  return {
    schemaVersion: Math.max(local.schemaVersion, remote.schemaVersion) as MetaDocument['schemaVersion'],
    collectionId: remote.collectionId ?? local.collectionId,
    isDemoSeed: false,
    shards: { ...(local.shards ?? {}), ...(remote.shards ?? {}) },
    ...(Object.keys(mergedMediaIndex).length > 0 ? { mediaIndex: mergedMediaIndex } : {}),
    decks,
    noteTypes: noteTypes.length > 0 ? noteTypes : local.noteTypes,
    presets: presets.length > 0 ? presets : local.presets,
    pinnedDeckIds,
    settings,
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
  };
}

/**
 * Полный 3-way merge снимков коллекции: base (последняя общая точка) vs local vs remote.
 */
export function threeWayMergeSnapshots(
  base: RepositoryDataSnapshot | null,
  local: RepositoryDataSnapshot,
  remote: RepositoryDataSnapshot,
  nowMs = Date.now(),
): MergeResult {
  const tombstones = mergeTombstones(local.tombstones, remote.tombstones);
  const { entries: revlog, addedFromRemote: revlogAddedCount } = mergeRevlogEntries(
    local.revlog,
    remote.revlog,
  );

  const notesOutcome = mergeNotesThreeWay(
    base?.notes ?? [],
    local.notes,
    remote.notes,
    tombstones,
    nowMs,
  );

  const activeNoteIds = new Set(notesOutcome.notes.map((n) => n.id));
  const cardsOutcome = mergeCardStatesThreeWay(
    base?.cards ?? [],
    local.cards,
    remote.cards,
    tombstones,
    activeNoteIds,
  );

  const mergedMeta = mergeMetaThreeWay(base?.meta ?? null, local.meta, remote.meta, tombstones);

  const summary: MergeSummary = {
    notesMerged: notesOutcome.notesMerged,
    notesAddedRemote: notesOutcome.notesAddedRemote,
    notesDeleted: notesOutcome.notesDeleted,
    srsDualReviewedCount: cardsOutcome.dualReviewedCount,
    revlogAddedCount,
    conflictsCreated: notesOutcome.conflicts.length,
  };

  return {
    merged: {
      meta: mergedMeta,
      notes: notesOutcome.notes,
      cards: cardsOutcome.cards,
      revlog,
      tombstones,
    },
    conflicts: notesOutcome.conflicts,
    summary,
  };
}
