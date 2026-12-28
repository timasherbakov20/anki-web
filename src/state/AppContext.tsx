import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  buildLibraryInstallBatch,
  computeQueueCounts,
  computeSubscriptionUpdate,
  createId,
  createInitialCardState,
  expectedCardOrdinals,
  getDailyProgressForDeck,
  getSiblingsToBury,
  getStudyDay,
  getSubtreeDeckIds,
  mergeMediaOriginalNames,
  sm2Scheduler,
  type AppSettings,
  type CardState,
  type Deck,
  type FullBackupDocument,
  type LibraryDeckDocument,
  type LibraryInstallMode,
  type LibrarySubscriptionUpdateResult,
  type MediaIndexEntry,
  type MetaDocument,
  type Note,
  type NoteType,
  type QueueCounts,
  type Rating,
  type RepositoryDataSnapshot,
  type RevlogEntry,
  type Sm2Preset,
  type SyncBaseRecord,
  type SyncConfig,
  type SyncConflict,
  type SyncStatusKind,
  type ThemeMode,
  type Tombstone,
  type UndoRecord,
} from '../core';
import { audioEngine } from '../audio/audioEngine';
import { downloadMediaFromGitHub } from '../services/githubMediaSync';
import {
  clearSyncState,
  commitReview,
  deleteDeckCascade,
  deleteNoteAndCards,
  exportFullBackup,
  importFullBackup,
  loadOrSeedCollection,
  loadSyncBase,
  loadSyncConfig,
  loadSyncConflicts,
  loadSyncQueue,
  putCards,
  replaceEntireSnapshot,
  resetToDemoCollection,
  revertUndo,
  rollbackApkgImportRecords,
  saveApkgImportBatch,
  saveDeckAndMeta,
  saveNoteAndCards,
  savePreSyncBackup,
  saveSyncBase,
  saveSyncConfig,
  saveSyncConflicts,
  saveSyncQueue,
  updatePresetInDb,
  updateSettingsInDb,
} from '../storage';
import {
  GitHubSyncError,
  verifyGitHubConnection,
  type VerifyResult,
} from '../services/githubSync';
import { executeGitHubSync } from './syncRunner';

export interface NoteDraft {
  id?: string;
  deckId: string;
  noteTypeId: string;
  fields: Record<string, string>;
  tags: string[];
}

export interface FirstConnectPromptState {
  remoteMeta: MetaDocument;
  branchCommitSha: string;
  collectionIdMismatch: boolean;
  isLocalUntouchedDemo: boolean;
}

export type ConflictResolution = 'local' | 'remote' | 'manual' | 'duplicate';

interface AppContextValue {
  ready: boolean;
  error: string | null;
  meta: MetaDocument | null;
  notes: Note[];
  cards: CardState[];
  revlog: RevlogEntry[];
  tombstones: Tombstone[];
  undoStack: UndoRecord[];
  toast: string | null;
  showToast: (msg: string) => void;
  getPresetForDeck: (deckId: string) => Sm2Preset;
  getNoteType: (noteTypeId: string) => NoteType | undefined;
  getDeckCounts: (deckId: string, nowMs?: number) => QueueCounts;
  getCurrentStudyDay: (nowMs?: number) => number;
  togglePinDeck: (deckId: string) => Promise<void>;
  createDeck: (input: { name: string; parentId: string | null; description?: string }) => Promise<Deck | null>;
  deleteDeck: (deckId: string) => Promise<void>;
  saveNote: (draft: NoteDraft) => Promise<Note | null>;
  deleteNote: (noteId: string) => Promise<void>;
  reviewCard: (card: CardState, rating: Rating, elapsedMs: number) => Promise<void>;
  buryCard: (card: CardState) => Promise<void>;
  toggleSuspendCard: (card: CardState) => Promise<void>;
  undoLast: () => Promise<UndoRecord | null>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  updatePreset: (preset: Sm2Preset) => Promise<void>;
  exportBackupJson: () => Promise<string>;
  importBackupJson: (raw: string) => Promise<void>;
  resetDemo: () => Promise<void>;
  // === Stage 2 GitHub Sync ===
  syncConfig: SyncConfig | null;
  syncStatus: SyncStatusKind;
  syncError: string | null;
  rateLimitResetAt: number | null;
  pendingChanges: number;
  conflicts: SyncConflict[];
  firstConnectPrompt: FirstConnectPromptState | null;
  lastSyncedAt: number | null;
  updateSyncCredentials: (input: {
    owner: string;
    repo: string;
    branch: string;
    token: string;
    autoSyncEnabled: boolean;
  }) => Promise<SyncConfig>;
  verifySyncConnection: (input?: {
    owner: string;
    repo: string;
    branch: string;
    token: string;
  }) => Promise<VerifyResult>;
  disconnectSync: () => Promise<void>;
  runSyncNow: (overrideConfig?: SyncConfig) => Promise<void>;
  resolveFirstConnect: (mode: 'replace' | 'merge' | 'cancel') => Promise<void>;
  resolveConflict: (
    conflictId: string,
    resolution: ConflictResolution,
    manualValue?: string,
  ) => Promise<void>;
  // === Stage 3.1 APKG Import ===
  applyApkgImportBatch: (batch: {
    decks: Deck[];
    noteTypes: NoteType[];
    notes: Note[];
    cards: CardState[];
    mediaIndexEntries: MediaIndexEntry[];
  }) => Promise<void>;
  rollbackApkgImport: (input: {
    deckIds: string[];
    noteTypeIds: string[];
    noteIds: string[];
    cardIds: string[];
    checkpointId?: string;
  }) => Promise<void>;
  // === Stage 3.2 Public Deck Library ===
  installLibraryDeck: (input: {
    doc: LibraryDeckDocument;
    libraryUrl: string;
    mode: LibraryInstallMode;
    mediaIndexEntries?: MediaIndexEntry[];
  }) => Promise<Deck | null>;
  applyLibrarySubscriptionUpdate: (input: {
    deckId: string;
    doc: LibraryDeckDocument;
    mediaIndexEntries?: MediaIndexEntry[];
  }) => Promise<LibrarySubscriptionUpdateResult | null>;
  triggerSyncDirty: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);
const AUTO_SYNC_DEBOUNCE_MS = 6000;

function applyThemeToDom(theme: ThemeMode): void {
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const shouldBeDark = theme === 'dark' || (theme === 'auto' && prefersDark);
  document.documentElement.classList.toggle('dark', shouldBeDark);
  try {
    localStorage.setItem('karta-theme', theme);
  } catch {
    // ignore private mode storage errors
  }
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<MetaDocument | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [cards, setCards] = useState<CardState[]>([]);
  const [revlog, setRevlog] = useState<RevlogEntry[]>([]);
  const [tombstones, setTombstones] = useState<Tombstone[]>([]);
  const [undoStack, setUndoStack] = useState<UndoRecord[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  // === Sync State ===
  const [syncConfig, setSyncConfig] = useState<SyncConfig | null>(null);
  const [syncBase, setSyncBase] = useState<SyncBaseRecord | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusKind>('local');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [rateLimitResetAt, setRateLimitResetAt] = useState<number | null>(null);
  const [pendingChanges, setPendingChanges] = useState<number>(0);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [firstConnectPrompt, setFirstConnectPrompt] = useState<FirstConnectPromptState | null>(null);

  const syncInFlightRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const snapshotRef = useRef<RepositoryDataSnapshot | null>(null);
  const syncConfigRef = useRef<SyncConfig | null>(null);
  const syncBaseRef = useRef<SyncBaseRecord | null>(null);
  const pendingRef = useRef<number>(0);
  const conflictsRef = useRef<SyncConflict[]>([]);

  useEffect(() => {
    if (meta) {
      snapshotRef.current = { meta, notes, cards, revlog, tombstones };
    }
  }, [meta, notes, cards, revlog, tombstones]);

  useEffect(() => {
    syncConfigRef.current = syncConfig;
  }, [syncConfig]);

  useEffect(() => {
    syncBaseRef.current = syncBase;
  }, [syncBase]);

  useEffect(() => {
    pendingRef.current = pendingChanges;
  }, [pendingChanges]);

  useEffect(() => {
    conflictsRef.current = conflicts;
  }, [conflicts]);

  // Подключаем докачку отсутствующих медиафайлов из приватного репозитория GitHub (второе устройство)
  useEffect(() => {
    if (!syncConfig?.token || !syncConfig.owner || !syncConfig.repo) {
      audioEngine.setRemoteMediaLoader(null);
      return;
    }
    audioEngine.setRemoteMediaLoader(async (sha256: string) => {
      const cfg = syncConfigRef.current;
      const curMeta = snapshotRef.current?.meta;
      if (!cfg?.token) return null;
      const entry = curMeta?.mediaIndex?.[sha256];
      const path = entry?.path ?? `media/${sha256.slice(0, 2)}/${sha256}.mp3`;
      const mimeType = entry?.mimeType ?? 'audio/mpeg';
      return downloadMediaFromGitHub(cfg, path, sha256, mimeType, (retryAtMs) => {
        setRateLimitResetAt(retryAtMs);
      });
    });
    return () => {
      audioEngine.setRemoteMediaLoader(null);
    };
  }, [syncConfig?.owner, syncConfig?.repo, syncConfig?.branch, syncConfig?.token]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const computeIdleStatus = useCallback(
    (
      cfg: SyncConfig | null,
      conflictList: SyncConflict[],
      lastErr: string | null,
    ): SyncStatusKind => {
      if (!cfg || !cfg.token) return 'local';
      if (conflictList.length > 0) return 'conflict';
      if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline';
      if (lastErr) return 'error';
      return cfg.lastSyncedCommitSha ? 'synced' : 'local';
    },
    [],
  );

  // Initial load from IndexedDB
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      loadOrSeedCollection(),
      loadSyncConfig(),
      loadSyncBase(),
      loadSyncConflicts(),
      loadSyncQueue(),
    ])
      .then(([snapshot, cfg, base, savedConflicts, queue]) => {
        if (cancelled) return;
        setMeta(snapshot.meta);
        setNotes(snapshot.notes);
        setCards(snapshot.cards);
        setRevlog(snapshot.revlog);
        setTombstones(snapshot.tombstones);
        applyThemeToDom(snapshot.meta.settings.theme);

        setSyncConfig(cfg);
        setSyncBase(base);
        setConflicts(savedConflicts);
        setPendingChanges(queue.pendingChanges);
        setSyncError(cfg?.lastError ?? null);
        setSyncStatus(computeIdleStatus(cfg, savedConflicts, cfg?.lastError ?? null));
        setReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Не удалось открыть локальную базу данных.');
        setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [computeIdleStatus]);

  // Listen to OS color-scheme changes when theme === 'auto'
  useEffect(() => {
    const theme = meta?.settings.theme ?? 'auto';
    if (theme !== 'auto' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => applyThemeToDom('auto');
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [meta?.settings.theme]);

  const runSyncInternal = useCallback(
    async (
      overrideConfig?: SyncConfig,
      forceFirstConnectMode?: 'replace' | 'merge',
    ) => {
      const cfg = overrideConfig ?? syncConfigRef.current;
      const localSnapshot = snapshotRef.current;
      if (!cfg || !cfg.token || !cfg.owner || !cfg.repo || !localSnapshot) {
        return;
      }
      if (syncInFlightRef.current) return;

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setSyncStatus('offline');
        return;
      }

      syncInFlightRef.current = true;
      setSyncStatus('syncing');
      setSyncError(null);
      setRateLimitResetAt(null);

      try {
        if (forceFirstConnectMode) {
          await savePreSyncBackup(localSnapshot);
        }

        const outcome = await executeGitHubSync({
          config: cfg,
          localSnapshot,
          base: syncBaseRef.current,
          forceFirstConnectMode,
          onRateLimit: (retryAtMs) => {
            setRateLimitResetAt(retryAtMs);
          },
        });

        if (outcome.kind === 'first_connect_remote_exists') {
          setFirstConnectPrompt({
            remoteMeta: outcome.remoteMeta,
            branchCommitSha: outcome.branchCommitSha,
            collectionIdMismatch: outcome.collectionIdMismatch,
            isLocalUntouchedDemo: outcome.isLocalUntouchedDemo,
          });
          setSyncStatus('local');
          return;
        }

        if (outcome.kind === 'up_to_date') {
          const updatedCfg: SyncConfig = {
            ...cfg,
            lastSyncedAt: Date.now(),
            lastError: null,
          };
          await saveSyncConfig(updatedCfg);
          await saveSyncQueue({ pendingChanges: 0, lastDirtyAt: null });
          setSyncConfig(updatedCfg);
          setPendingChanges(0);
          setSyncStatus(conflictsRef.current.length > 0 ? 'conflict' : 'synced');
          return;
        }

        // Synced / merged outcome
        const persisted = await replaceEntireSnapshot(outcome.snapshot);
        setMeta(persisted.meta);
        setNotes(persisted.notes);
        setCards(persisted.cards);
        setRevlog(persisted.revlog);
        setTombstones(persisted.tombstones);
        applyThemeToDom(persisted.meta.settings.theme);

        // Merge any existing unresolved conflicts with newly discovered conflicts
        const existingMap = new Map(conflictsRef.current.map((c) => [c.id, c]));
        for (const c of outcome.conflicts) existingMap.set(c.id, c);
        const mergedConflicts = Array.from(existingMap.values());

        await saveSyncBase(outcome.base);
        await saveSyncConflicts(mergedConflicts);
        await saveSyncQueue({ pendingChanges: 0, lastDirtyAt: null });

        const updatedCfg: SyncConfig = {
          ...cfg,
          lastSyncedCommitSha: outcome.base.commitSha,
          lastSyncedAt: Date.now(),
          lastError: null,
        };
        await saveSyncConfig(updatedCfg);

        setSyncBase(outcome.base);
        setConflicts(mergedConflicts);
        setPendingChanges(0);
        setSyncConfig(updatedCfg);
        setFirstConnectPrompt(null);
        setRateLimitResetAt(null);

        if (mergedConflicts.length > 0) {
          setSyncStatus('conflict');
          showToast(`Обнаружено конфликтов: ${mergedConflicts.length}`);
        } else {
          setSyncStatus('synced');
          if (outcome.srsDualReviewedCount > 0) {
            showToast(
              `Слиты повторения с двух устройств (${outcome.srsDualReviewedCount}), вся история сохранена`,
            );
          } else if (outcome.pushed || outcome.revlogAddedCount > 0) {
            showToast('Синхронизация завершена');
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Неизвестная ошибка синхронизации.';
        if (err instanceof GitHubSyncError && err.code === 'schema_mismatch') {
          setSyncStatus('schema_blocked');
          setSyncError(msg);
        } else if (err instanceof GitHubSyncError && err.code === 'network') {
          setSyncStatus('offline');
          setSyncError(msg);
        } else {
          if (err instanceof GitHubSyncError && err.retryAtMs) {
            setRateLimitResetAt(err.retryAtMs);
          }
          setSyncStatus('error');
          setSyncError(msg);
          const failedCfg: SyncConfig = { ...cfg, lastError: msg };
          await saveSyncConfig(failedCfg);
          setSyncConfig(failedCfg);
        }
      } finally {
        syncInFlightRef.current = false;
      }
    },
    [showToast],
  );

  const runSyncNow = useCallback(
    async (overrideConfig?: SyncConfig) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      await runSyncInternal(overrideConfig);
    },
    [runSyncInternal],
  );

  const markDirty = useCallback(() => {
    const nextPending = pendingRef.current + 1;
    setPendingChanges(nextPending);
    void saveSyncQueue({ pendingChanges: nextPending, lastDirtyAt: Date.now() });

    const cfg = syncConfigRef.current;
    if (cfg && cfg.token && cfg.autoSyncEnabled && cfg.lastSyncedCommitSha) {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void runSyncInternal();
      }, AUTO_SYNC_DEBOUNCE_MS);
    }
  }, [runSyncInternal]);

  // Background sync on tab focus / visibilitychange & reconnect
  useEffect(() => {
    const onOnline = () => {
      const cfg = syncConfigRef.current;
      if (cfg && cfg.token && cfg.autoSyncEnabled && cfg.lastSyncedCommitSha) {
        void runSyncInternal();
      } else {
        setSyncStatus(computeIdleStatus(cfg, conflictsRef.current, cfg?.lastError ?? null));
      }
    };
    const onOffline = () => {
      if (syncConfigRef.current?.token) {
        setSyncStatus('offline');
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        const cfg = syncConfigRef.current;
        if (cfg && cfg.token && cfg.autoSyncEnabled && cfg.lastSyncedCommitSha) {
          void runSyncInternal();
        }
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [runSyncInternal, computeIdleStatus]);

  const markCollectionModified = useCallback(() => {
    setMeta((prev) =>
      prev ? { ...prev, isDemoSeed: false, updatedAt: Date.now() } : prev,
    );
  }, []);

  const getCurrentStudyDay = useCallback(
    (nowMs = Date.now()) => getStudyDay(nowMs, meta?.settings.rolloverHour ?? 4),
    [meta?.settings.rolloverHour],
  );

  const getPresetForDeck = useCallback(
    (deckId: string): Sm2Preset => {
      const fallback = meta!.presets[0];
      const deck = meta?.decks.find((d) => d.id === deckId);
      if (!deck) return fallback;
      return meta?.presets.find((p) => p.id === deck.presetId) ?? fallback;
    },
    [meta],
  );

  const getNoteType = useCallback(
    (noteTypeId: string): NoteType | undefined =>
      meta?.noteTypes.find((nt) => nt.id === noteTypeId),
    [meta?.noteTypes],
  );

  const getDeckCounts = useCallback(
    (deckId: string, nowMs = Date.now()): QueueCounts => {
      if (!meta) {
        return {
          newCount: 0,
          learningCount: 0,
          reviewCount: 0,
          totalDue: 0,
          totalCards: 0,
          suspendedCount: 0,
        };
      }
      const subtree = getSubtreeDeckIds(meta.decks, deckId);
      const deckCards = cards.filter((c) => subtree.has(c.deckId));
      const preset = getPresetForDeck(deckId);
      const studyDay = getStudyDay(nowMs, meta.settings.rolloverHour);
      const progress = getDailyProgressForDeck(revlog, subtree, studyDay);
      return computeQueueCounts(deckCards, preset, progress, nowMs, meta.settings.rolloverHour);
    },
    [meta, cards, revlog, getPresetForDeck],
  );

  const togglePinDeck = useCallback(
    async (deckId: string) => {
      if (!meta) return;
      const isPinned = meta.pinnedDeckIds.includes(deckId);
      const pinnedDeckIds = isPinned
        ? meta.pinnedDeckIds.filter((id) => id !== deckId)
        : [...meta.pinnedDeckIds, deckId];
      const nextMeta = await saveDeckAndMeta(
        meta.decks,
        pinnedDeckIds,
        { ...meta, isDemoSeed: false },
      );
      setMeta(nextMeta);
      markDirty();
    },
    [meta, markDirty],
  );

  const createDeck = useCallback(
    async (input: { name: string; parentId: string | null; description?: string }) => {
      if (!meta) return null;
      const name = input.name.trim();
      if (!name) return null;
      const now = Date.now();
      const deck: Deck = {
        id: createId('deck'),
        name,
        parentId: input.parentId,
        presetId: meta.settings.defaultPresetId || meta.presets[0].id,
        description: input.description?.trim() || undefined,
        sortOrder: meta.decks.length,
        createdAt: now,
        updatedAt: now,
      };
      const decks = [...meta.decks, deck];
      const nextMeta = await saveDeckAndMeta(
        decks,
        meta.pinnedDeckIds,
        { ...meta, isDemoSeed: false },
      );
      setMeta(nextMeta);
      showToast(`Колода «${name}» создана`);
      markDirty();
      return deck;
    },
    [meta, showToast, markDirty],
  );

  const deleteDeck = useCallback(
    async (deckId: string) => {
      if (!meta) return;
      const subtree = getSubtreeDeckIds(meta.decks, deckId);
      const notesToDelete = notes.filter((n) => subtree.has(n.deckId)).map((n) => n.id);
      const cardsToDelete = cards.filter((c) => subtree.has(c.deckId)).map((c) => c.id);
      const nextMeta = await deleteDeckCascade(
        { ...meta, isDemoSeed: false },
        subtree,
        notesToDelete,
        cardsToDelete,
      );
      setMeta(nextMeta);
      setNotes((prev) => prev.filter((n) => !subtree.has(n.deckId)));
      setCards((prev) => prev.filter((c) => !subtree.has(c.deckId)));
      showToast('Колода удалена');
      markDirty();
    },
    [meta, notes, cards, showToast, markDirty],
  );

  const saveNote = useCallback(
    async (draft: NoteDraft): Promise<Note | null> => {
      if (!meta) return null;
      const noteType = meta.noteTypes.find((nt) => nt.id === draft.noteTypeId);
      if (!noteType) return null;
      const now = Date.now();
      const existing = draft.id ? notes.find((n) => n.id === draft.id) : undefined;

      const fieldUpdatedAt: Record<string, number> = { ...(existing?.fieldUpdatedAt ?? {}) };
      for (const [k, v] of Object.entries(draft.fields)) {
        if (!existing || existing.fields[k] !== v) {
          fieldUpdatedAt[k] = now;
        }
      }

      const note: Note = existing
        ? {
            ...existing,
            deckId: draft.deckId,
            noteTypeId: draft.noteTypeId,
            fields: { ...draft.fields },
            fieldUpdatedAt,
            tags: draft.tags,
            updatedAt: now,
          }
        : {
            id: createId('note'),
            deckId: draft.deckId,
            noteTypeId: draft.noteTypeId,
            fields: { ...draft.fields },
            fieldUpdatedAt,
            tags: draft.tags,
            createdAt: now,
            updatedAt: now,
          };

      const desiredOrdinals = expectedCardOrdinals(note, noteType);
      const existingCards = cards.filter((c) => c.noteId === note.id);
      const maxNewOrder = cards.reduce((acc, c) => Math.max(acc, c.newOrder ?? 0), 0);
      let nextOrder = maxNewOrder + 1;
      const preset = getPresetForDeck(note.deckId);

      const cardsToPut: CardState[] = [];
      const removedCardIds: string[] = [];

      for (const ord of desiredOrdinals) {
        const match = existingCards.find((c) => c.templateOrdinal === ord);
        if (match) {
          cardsToPut.push(
            match.deckId !== note.deckId ? { ...match, deckId: note.deckId, updatedAt: now } : match,
          );
        } else {
          cardsToPut.push(
            createInitialCardState({
              id: createId('card'),
              noteId: note.id,
              deckId: note.deckId,
              templateOrdinal: ord,
              newOrder: nextOrder++,
              startingEase: preset.startingEase,
              nowMs: now,
            }),
          );
        }
      }

      for (const ec of existingCards) {
        if (!desiredOrdinals.includes(ec.templateOrdinal)) {
          removedCardIds.push(ec.id);
        }
      }

      await saveNoteAndCards(note, cardsToPut, removedCardIds);

      setNotes((prev) =>
        existing ? prev.map((n) => (n.id === note.id ? note : n)) : [note, ...prev],
      );
      setCards((prev) => {
        const removedSet = new Set(removedCardIds);
        const putMap = new Map(cardsToPut.map((c) => [c.id, c]));
        const updated = prev
          .filter((c) => !removedSet.has(c.id))
          .map((c) => putMap.get(c.id) ?? c);
        for (const c of cardsToPut) {
          if (!prev.some((p) => p.id === c.id)) updated.push(c);
        }
        return updated;
      });
      markCollectionModified();
      showToast(existing ? 'Заметка обновлена' : 'Заметка добавлена');
      markDirty();
      return note;
    },
    [meta, notes, cards, getPresetForDeck, showToast, markDirty, markCollectionModified],
  );

  const deleteNote = useCallback(
    async (noteId: string) => {
      const cardIds = cards.filter((c) => c.noteId === noteId).map((c) => c.id);
      const newTombs = await deleteNoteAndCards(noteId, cardIds);
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
      setCards((prev) => prev.filter((c) => c.noteId !== noteId));
      setTombstones((prev) => [...prev, ...newTombs]);
      markCollectionModified();
      showToast('Заметка удалена');
      markDirty();
    },
    [cards, showToast, markDirty, markCollectionModified],
  );

  const reviewCard = useCallback(
    async (card: CardState, rating: Rating, elapsedMs: number) => {
      if (!meta) return;
      const nowMs = Date.now();
      const studyDay = getStudyDay(nowMs, meta.settings.rolloverHour);
      const preset = getPresetForDeck(card.deckId);

      const result = sm2Scheduler.apply(card, rating, {
        nowMs,
        rolloverHour: meta.settings.rolloverHour,
        studyDay,
        preset,
        elapsedMs,
      });

      const siblingsToBury = getSiblingsToBury(cards, card, preset, studyDay);
      const buriedSiblingsAfter = siblingsToBury.map((sib) => ({
        ...sib,
        buriedUntilDay: studyDay,
        updatedAt: nowMs,
      }));

      await commitReview(result.nextCard, buriedSiblingsAfter, result.revlogEntry);

      const buryMap = new Map(buriedSiblingsAfter.map((s) => [s.id, s]));
      setCards((prev) =>
        prev.map((c) => {
          if (c.id === result.nextCard.id) return result.nextCard;
          return buryMap.get(c.id) ?? c;
        }),
      );
      setRevlog((prev) => [...prev, result.revlogEntry]);
      setUndoStack((prev) => [
        ...prev.slice(-24),
        {
          cardBefore: { ...card },
          buriedSiblingsBefore: siblingsToBury.map((s) => ({ ...s })),
          revlogId: result.revlogEntry.id,
          deckId: card.deckId,
          studyDay,
          action: 'review',
          createdAt: nowMs,
        },
      ]);
      markCollectionModified();
      markDirty();
    },
    [meta, cards, getPresetForDeck, markDirty, markCollectionModified],
  );

  const buryCard = useCallback(
    async (card: CardState) => {
      if (!meta) return;
      const nowMs = Date.now();
      const studyDay = getStudyDay(nowMs, meta.settings.rolloverHour);
      const nextCard: CardState = { ...card, buriedUntilDay: studyDay, updatedAt: nowMs };
      await putCards([nextCard]);
      setCards((prev) => prev.map((c) => (c.id === nextCard.id ? nextCard : c)));
      setUndoStack((prev) => [
        ...prev.slice(-24),
        {
          cardBefore: { ...card },
          buriedSiblingsBefore: [],
          revlogId: null,
          deckId: card.deckId,
          studyDay,
          action: 'bury',
          createdAt: nowMs,
        },
      ]);
      showToast('Карточка отложена до завтра');
      markDirty();
    },
    [meta, showToast, markDirty],
  );

  const toggleSuspendCard = useCallback(
    async (card: CardState) => {
      if (!meta) return;
      const nowMs = Date.now();
      const studyDay = getStudyDay(nowMs, meta.settings.rolloverHour);
      const nextCard: CardState = {
        ...card,
        suspended: !card.suspended,
        updatedAt: nowMs,
      };
      await putCards([nextCard]);
      setCards((prev) => prev.map((c) => (c.id === nextCard.id ? nextCard : c)));
      setUndoStack((prev) => [
        ...prev.slice(-24),
        {
          cardBefore: { ...card },
          buriedSiblingsBefore: [],
          revlogId: null,
          deckId: card.deckId,
          studyDay,
          action: 'suspend',
          createdAt: nowMs,
        },
      ]);
      showToast(nextCard.suspended ? 'Карточка приостановлена' : 'Карточка возвращена в очередь');
      markDirty();
    },
    [meta, showToast, markDirty],
  );

  const undoLast = useCallback(async (): Promise<UndoRecord | null> => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return null;

    await revertUndo(last.cardBefore, last.buriedSiblingsBefore, last.revlogId);
    const sibMap = new Map(last.buriedSiblingsBefore.map((s) => [s.id, s]));

    setCards((prev) =>
      prev.map((c) => {
        if (c.id === last.cardBefore.id) return last.cardBefore;
        return sibMap.get(c.id) ?? c;
      }),
    );
    if (last.revlogId) {
      setRevlog((prev) => prev.filter((r) => r.id !== last.revlogId));
    }
    setUndoStack((prev) => prev.slice(0, -1));
    showToast('Действие отменено');
    markDirty();
    return last;
  }, [undoStack, showToast, markDirty]);

  const updateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      if (!meta) return;
      const nextSettings: AppSettings = { ...meta.settings, ...patch };
      const nextMeta = await updateSettingsInDb(meta, nextSettings);
      setMeta(nextMeta);
      if (patch.theme) {
        applyThemeToDom(patch.theme);
      }
      markDirty();
    },
    [meta, markDirty],
  );

  const updatePreset = useCallback(
    async (preset: Sm2Preset) => {
      if (!meta) return;
      const nextMeta = await updatePresetInDb(meta, preset);
      setMeta(nextMeta);
      showToast('Параметры SM-2 сохранены');
      markDirty();
    },
    [meta, showToast, markDirty],
  );

  const exportBackupJson = useCallback(async () => {
    const doc = await exportFullBackup();
    return JSON.stringify(doc, null, 2);
  }, []);

  const importBackupJson = useCallback(
    async (raw: string) => {
      const parsed = JSON.parse(raw) as FullBackupDocument;
      const snapshot = await importFullBackup(parsed);
      setMeta(snapshot.meta);
      setNotes(snapshot.notes);
      setCards(snapshot.cards);
      setRevlog(snapshot.revlog);
      setTombstones(snapshot.tombstones);
      setUndoStack([]);
      applyThemeToDom(snapshot.meta.settings.theme);
      showToast('Резервная копия восстановлена');
      markDirty();
    },
    [showToast, markDirty],
  );

  const resetDemo = useCallback(async () => {
    const snapshot = await resetToDemoCollection();
    setMeta(snapshot.meta);
    setNotes(snapshot.notes);
    setCards(snapshot.cards);
    setRevlog(snapshot.revlog);
    setTombstones(snapshot.tombstones);
    setUndoStack([]);
    applyThemeToDom(snapshot.meta.settings.theme);
    showToast('Демо-коллекция восстановлена');
  }, [showToast]);

  // === Stage 2 GitHub Sync actions ===

  const updateSyncCredentials = useCallback(
    async (input: {
      owner: string;
      repo: string;
      branch: string;
      token: string;
      autoSyncEnabled: boolean;
    }): Promise<SyncConfig> => {
      const prev = syncConfigRef.current;
      const repoChanged =
        !prev ||
        prev.owner !== input.owner.trim() ||
        prev.repo !== input.repo.trim() ||
        prev.branch !== input.branch.trim();

      const nextCfg: SyncConfig = {
        owner: input.owner.trim(),
        repo: input.repo.trim(),
        branch: input.branch.trim() || 'main',
        token: input.token.trim(),
        autoSyncEnabled: input.autoSyncEnabled,
        lastSyncedCommitSha: repoChanged ? null : (prev?.lastSyncedCommitSha ?? null),
        lastSyncedAt: repoChanged ? null : (prev?.lastSyncedAt ?? null),
        lastError: null,
      };
      if (repoChanged) {
        await saveSyncBase(null);
        setSyncBase(null);
      }
      await saveSyncConfig(nextCfg);
      setSyncConfig(nextCfg);
      setSyncError(null);
      setRateLimitResetAt(null);
      setSyncStatus(
        nextCfg.token ? (nextCfg.lastSyncedCommitSha ? 'synced' : 'local') : 'local',
      );
      return nextCfg;
    },
    [],
  );

  const verifySyncConnection = useCallback(
    async (input?: {
      owner: string;
      repo: string;
      branch: string;
      token: string;
    }): Promise<VerifyResult> => {
      const cfg = input ?? syncConfigRef.current;
      if (!cfg) {
        throw new GitHubSyncError('unauthorized', 'Заполните параметры подключения.');
      }
      const res = await verifyGitHubConnection(cfg, (retryAtMs) =>
        setRateLimitResetAt(retryAtMs),
      );
      if (res.remoteMeta && (res.remoteMeta.schemaVersion ?? 1) > 1) {
        setSyncStatus('schema_blocked');
        setSyncError(
          `Удалённая схема (v${res.remoteMeta.schemaVersion}) новее поддерживаемой. Обновите приложение.`,
        );
      }
      return res;
    },
    [],
  );

  const disconnectSync = useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    await clearSyncState();
    setSyncConfig(null);
    setSyncBase(null);
    setConflicts([]);
    setPendingChanges(0);
    setSyncError(null);
    setRateLimitResetAt(null);
    setFirstConnectPrompt(null);
    setSyncStatus('local');
    showToast('Токен удалён с устройства, локальный режим активен');
  }, [showToast]);

  const resolveFirstConnect = useCallback(
    async (mode: 'replace' | 'merge' | 'cancel') => {
      if (mode === 'cancel') {
        setFirstConnectPrompt(null);
        return;
      }
      setFirstConnectPrompt(null);
      await runSyncInternal(undefined, mode);
    },
    [runSyncInternal],
  );

  const resolveConflict = useCallback(
    async (
      conflictId: string,
      resolution: ConflictResolution,
      manualValue?: string,
    ) => {
      const conflict = conflictsRef.current.find((c) => c.id === conflictId);
      if (!conflict || !meta) return;

      const now = Date.now();
      let updatedNote: Note | null = null;

      if (conflict.kind === 'note_field' && conflict.field) {
        const existing = notes.find((n) => n.id === conflict.noteId);
        if (existing) {
          if (resolution === 'duplicate' && conflict.remoteNote) {
            const copyNote: Note = {
              ...conflict.remoteNote,
              id: createId('note'),
              tags: Array.from(new Set([...existing.tags, 'копия'])),
              createdAt: now,
              updatedAt: now,
            };
            const nt = getNoteType(copyNote.noteTypeId);
            if (nt) {
              await saveNote({
                deckId: copyNote.deckId,
                noteTypeId: copyNote.noteTypeId,
                fields: copyNote.fields,
                tags: copyNote.tags,
              });
            }
          } else {
            const nextFieldValue =
              resolution === 'remote'
                ? (conflict.remoteValue ?? '')
                : resolution === 'manual'
                  ? (manualValue ?? existing.fields[conflict.field] ?? '')
                  : (conflict.localValue ?? existing.fields[conflict.field] ?? '');

            updatedNote = {
              ...existing,
              fields: { ...existing.fields, [conflict.field]: nextFieldValue },
              fieldUpdatedAt: { ...existing.fieldUpdatedAt, [conflict.field]: now },
              updatedAt: now,
            };
            const relatedCards = cards.filter((c) => c.noteId === updatedNote!.id);
            await saveNoteAndCards(updatedNote, relatedCards, []);
            setNotes((prev) =>
              prev.map((n) => (n.id === updatedNote!.id ? updatedNote! : n)),
            );
          }
        }
      } else if (conflict.kind === 'note_delete_vs_edit') {
        if (resolution === 'remote' && !conflict.remoteNote) {
          await deleteNote(conflict.noteId);
        } else if (resolution === 'remote' && conflict.remoteNote) {
          await saveNote({
            id: conflict.remoteNote.id,
            deckId: conflict.remoteNote.deckId,
            noteTypeId: conflict.remoteNote.noteTypeId,
            fields: conflict.remoteNote.fields,
            tags: conflict.remoteNote.tags,
          });
        } else if (resolution === 'local' && !conflict.localNote) {
          await deleteNote(conflict.noteId);
        } else if (resolution === 'duplicate' && (conflict.remoteNote || conflict.localNote)) {
          const src = conflict.remoteNote ?? conflict.localNote!;
          await saveNote({
            deckId: src.deckId,
            noteTypeId: src.noteTypeId,
            fields: src.fields,
            tags: Array.from(new Set([...src.tags, 'копия'])),
          });
        }
      }

      const remaining = conflictsRef.current.filter((c) => c.id !== conflictId);
      await saveSyncConflicts(remaining);
      setConflicts(remaining);
      setSyncStatus(
        remaining.length > 0
          ? 'conflict'
          : syncConfigRef.current?.lastSyncedCommitSha
            ? 'synced'
            : 'local',
      );
      showToast('Конфликт разрешён');
      markDirty();
    },
    [meta, notes, cards, getNoteType, saveNote, deleteNote, showToast, markDirty],
  );

  const applyApkgImportBatch = useCallback(
    async (batch: {
      decks: Deck[];
      noteTypes: NoteType[];
      notes: Note[];
      cards: CardState[];
      mediaIndexEntries: MediaIndexEntry[];
    }) => {
      const currentMeta = snapshotRef.current?.meta;
      if (!currentMeta) return;

      const deckMap = new Map(currentMeta.decks.map((d) => [d.id, d]));
      for (const d of batch.decks) deckMap.set(d.id, d);

      const ntMap = new Map(currentMeta.noteTypes.map((nt) => [nt.id, nt]));
      for (const nt of batch.noteTypes) ntMap.set(nt.id, nt);

      const mediaIndex: Record<string, MediaIndexEntry> = {
        ...(currentMeta.mediaIndex ?? {}),
      };
      for (const entry of batch.mediaIndexEntries) {
        const prev = mediaIndex[entry.sha256];
        mediaIndex[entry.sha256] = prev
          ? {
              ...prev,
              originalNames: mergeMediaOriginalNames(prev.originalNames, entry.originalNames),
            }
          : {
              ...entry,
              originalNames: mergeMediaOriginalNames([], entry.originalNames),
            };
      }

      const nextMeta: MetaDocument = {
        ...currentMeta,
        isDemoSeed: false,
        decks: Array.from(deckMap.values()),
        noteTypes: Array.from(ntMap.values()),
        ...(Object.keys(mediaIndex).length > 0 ? { mediaIndex } : {}),
        updatedAt: Date.now(),
      };

      await saveApkgImportBatch({
        meta: nextMeta,
        notes: batch.notes,
        cards: batch.cards,
      });

      snapshotRef.current = {
        ...snapshotRef.current!,
        meta: nextMeta,
        notes: [...snapshotRef.current!.notes, ...batch.notes],
        cards: [...snapshotRef.current!.cards, ...batch.cards],
      };

      setMeta(nextMeta);
      if (batch.notes.length > 0) {
        setNotes((prev) => [...prev, ...batch.notes]);
      }
      if (batch.cards.length > 0) {
        setCards((prev) => [...prev, ...batch.cards]);
      }
    },
    [],
  );

  const rollbackApkgImport = useCallback(
    async (input: {
      deckIds: string[];
      noteTypeIds: string[];
      noteIds: string[];
      cardIds: string[];
      checkpointId?: string;
    }) => {
      const snap = snapshotRef.current;
      if (!snap) return;

      const deckSet = new Set(input.deckIds);
      const ntSet = new Set(input.noteTypeIds);
      const noteSet = new Set(input.noteIds);
      const cardSet = new Set(input.cardIds);

      const nextMeta: MetaDocument = {
        ...snap.meta,
        decks: snap.meta.decks.filter((d) => !deckSet.has(d.id)),
        noteTypes: snap.meta.noteTypes.filter((nt) => !ntSet.has(nt.id)),
        pinnedDeckIds: snap.meta.pinnedDeckIds.filter((id) => !deckSet.has(id)),
        updatedAt: Date.now(),
      };

      await rollbackApkgImportRecords({
        meta: nextMeta,
        noteIds: input.noteIds,
        cardIds: input.cardIds,
        checkpointId: input.checkpointId,
      });

      const nextNotes = snap.notes.filter((n) => !noteSet.has(n.id));
      const nextCards = snap.cards.filter((c) => !cardSet.has(c.id));

      snapshotRef.current = {
        ...snap,
        meta: nextMeta,
        notes: nextNotes,
        cards: nextCards,
      };
      setMeta(nextMeta);
      setNotes(nextNotes);
      setCards(nextCards);
    },
    [],
  );

  const installLibraryDeck = useCallback(
    async (input: {
      doc: LibraryDeckDocument;
      libraryUrl: string;
      mode: LibraryInstallMode;
      mediaIndexEntries?: MediaIndexEntry[];
    }): Promise<Deck | null> => {
      const snap = snapshotRef.current;
      if (!snap) return null;
      const presetId = snap.meta.settings.defaultPresetId || snap.meta.presets[0].id;
      const preset = snap.meta.presets.find((p) => p.id === presetId) ?? snap.meta.presets[0];
      const maxNewOrder = snap.cards.reduce((acc, c) => Math.max(acc, c.newOrder ?? 0), 0);

      const batch = buildLibraryInstallBatch({
        doc: input.doc,
        libraryUrl: input.libraryUrl,
        mode: input.mode,
        existingNoteTypes: snap.meta.noteTypes,
        presetId: preset.id,
        startingEase: preset.startingEase,
        sortOrder: snap.meta.decks.length,
        existingMaxNewOrder: maxNewOrder,
      });

      await applyApkgImportBatch({
        decks: [batch.deck],
        noteTypes: batch.noteTypes,
        notes: batch.notes,
        cards: batch.cards,
        mediaIndexEntries: input.mediaIndexEntries ?? [],
      });

      showToast(
        input.mode === 'subscribe'
          ? `Подписка оформлена: «${batch.deck.name}» (${batch.cards.length} карт.)`
          : `Добавлена копия: «${batch.deck.name}» (${batch.cards.length} карт.)`,
      );
      markDirty();
      return batch.deck;
    },
    [applyApkgImportBatch, showToast, markDirty],
  );

  const applyLibrarySubscriptionUpdate = useCallback(
    async (input: {
      deckId: string;
      doc: LibraryDeckDocument;
      mediaIndexEntries?: MediaIndexEntry[];
    }): Promise<LibrarySubscriptionUpdateResult | null> => {
      const snap = snapshotRef.current;
      if (!snap) return null;
      const deck = snap.meta.decks.find((d) => d.id === input.deckId);
      if (!deck?.source) return null;

      const preset =
        snap.meta.presets.find((p) => p.id === deck.presetId) ?? snap.meta.presets[0];
      const maxNewOrder = snap.cards.reduce((acc, c) => Math.max(acc, c.newOrder ?? 0), 0);

      const diff = computeSubscriptionUpdate({
        deck,
        doc: input.doc,
        existingNotes: snap.notes,
        existingCards: snap.cards,
        existingNoteTypes: snap.meta.noteTypes,
        startingEase: preset.startingEase,
        existingMaxNewOrder: maxNewOrder,
      });

      const ntMap = new Map(snap.meta.noteTypes.map((nt) => [nt.id, nt]));
      for (const nt of diff.noteTypesToUpsert) ntMap.set(nt.id, nt);

      const mediaIndex: Record<string, MediaIndexEntry> = {
        ...(snap.meta.mediaIndex ?? {}),
      };
      for (const entry of input.mediaIndexEntries ?? []) {
        const prev = mediaIndex[entry.sha256];
        mediaIndex[entry.sha256] = prev
          ? {
              ...prev,
              originalNames: mergeMediaOriginalNames(prev.originalNames, entry.originalNames),
            }
          : {
              ...entry,
              originalNames: mergeMediaOriginalNames([], entry.originalNames),
            };
      }

      const nextMeta: MetaDocument = {
        ...snap.meta,
        isDemoSeed: false,
        decks: snap.meta.decks.map((d) => (d.id === deck.id ? diff.updatedDeck : d)),
        noteTypes: Array.from(ntMap.values()),
        ...(Object.keys(mediaIndex).length > 0 ? { mediaIndex } : {}),
        updatedAt: Date.now(),
      };

      const changedNotes = [...diff.notesToUpdate, ...diff.newNotes];
      await saveApkgImportBatch({
        meta: nextMeta,
        notes: changedNotes,
        cards: diff.newCards,
      });

      const updatedNoteMap = new Map(diff.notesToUpdate.map((n) => [n.id, n]));
      const nextNotes = [
        ...snap.notes.map((n) => updatedNoteMap.get(n.id) ?? n),
        ...diff.newNotes,
      ];
      const nextCards = [...snap.cards, ...diff.newCards];

      snapshotRef.current = {
        ...snap,
        meta: nextMeta,
        notes: nextNotes,
        cards: nextCards,
      };
      setMeta(nextMeta);
      setNotes(nextNotes);
      setCards(nextCards);

      if (diff.updatedCount > 0 || diff.addedCount > 0) {
        showToast(
          `Обновлено: ${diff.updatedCount}, добавлено: ${diff.addedCount} (прогресс сохранён)`,
        );
        markDirty();
      } else {
        showToast(`«${deck.name}» уже актуальна (v${input.doc.version})`);
      }

      return diff;
    },
    [showToast, markDirty],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      ready,
      error,
      meta,
      notes,
      cards,
      revlog,
      tombstones,
      undoStack,
      toast,
      showToast,
      getPresetForDeck,
      getNoteType,
      getDeckCounts,
      getCurrentStudyDay,
      togglePinDeck,
      createDeck,
      deleteDeck,
      saveNote,
      deleteNote,
      reviewCard,
      buryCard,
      toggleSuspendCard,
      undoLast,
      updateSettings,
      updatePreset,
      exportBackupJson,
      importBackupJson,
      resetDemo,
      syncConfig,
      syncStatus,
      syncError,
      rateLimitResetAt,
      pendingChanges,
      conflicts,
      firstConnectPrompt,
      lastSyncedAt: syncConfig?.lastSyncedAt ?? null,
      updateSyncCredentials,
      verifySyncConnection,
      disconnectSync,
      runSyncNow,
      resolveFirstConnect,
      resolveConflict,
      applyApkgImportBatch,
      rollbackApkgImport,
      installLibraryDeck,
      applyLibrarySubscriptionUpdate,
      triggerSyncDirty: markDirty,
    }),
    [
      ready,
      error,
      meta,
      notes,
      cards,
      revlog,
      tombstones,
      undoStack,
      toast,
      showToast,
      getPresetForDeck,
      getNoteType,
      getDeckCounts,
      getCurrentStudyDay,
      togglePinDeck,
      createDeck,
      deleteDeck,
      saveNote,
      deleteNote,
      reviewCard,
      buryCard,
      toggleSuspendCard,
      undoLast,
      updateSettings,
      updatePreset,
      exportBackupJson,
      importBackupJson,
      resetDemo,
      syncConfig,
      syncStatus,
      syncError,
      rateLimitResetAt,
      pendingChanges,
      conflicts,
      firstConnectPrompt,
      updateSyncCredentials,
      verifySyncConnection,
      disconnectSync,
      runSyncNow,
      resolveFirstConnect,
      resolveConflict,
      applyApkgImportBatch,
      rollbackApkgImport,
      installLibraryDeck,
      applyLibrarySubscriptionUpdate,
      markDirty,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
