import type {
  CardState,
  MetaDocument,
  Note,
  RevlogEntry,
  Tombstone,
} from '../schema';

export const SYNC_DATA_PREFIX = 'data';
export const DECK_SHARD_MAX_BYTES = 500 * 1024; // 500 КБ

export interface RepositoryDataSnapshot {
  meta: MetaDocument;
  notes: Note[];
  cards: CardState[];
  revlog: RevlogEntry[];
  tombstones: Tombstone[];
}

export type SyncConflictKind = 'note_field' | 'note_delete_vs_edit';

export interface SyncConflict {
  id: string;
  kind: SyncConflictKind;
  noteId: string;
  deckId: string;
  label: string;
  field?: string;
  baseValue?: string;
  localValue?: string;
  remoteValue?: string;
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  localNote?: Note;
  remoteNote?: Note;
  createdAt: number;
}

export interface MergeSummary {
  notesMerged: number;
  notesAddedRemote: number;
  notesDeleted: number;
  srsDualReviewedCount: number;
  revlogAddedCount: number;
  conflictsCreated: number;
}

export interface MergeResult {
  merged: RepositoryDataSnapshot;
  conflicts: SyncConflict[];
  summary: MergeSummary;
}

export type SyncStatusKind =
  | 'local'
  | 'synced'
  | 'offline'
  | 'syncing'
  | 'conflict'
  | 'error'
  | 'schema_blocked';

export interface SyncConfig {
  owner: string;
  repo: string;
  branch: string;
  token: string;
  autoSyncEnabled: boolean;
  lastSyncedCommitSha: string | null;
  lastSyncedAt: number | null;
  lastError: string | null;
}

export interface SyncBaseRecord {
  commitSha: string;
  files: Record<string, string>;
  snapshot: RepositoryDataSnapshot;
  savedAt: number;
}

export interface SyncQueueState {
  pendingChanges: number;
  lastDirtyAt: number | null;
}
