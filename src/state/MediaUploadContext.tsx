import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { MediaQueueItem } from '../core';
import {
  MEDIA_SIZE_SOFT_LIMIT_BYTES,
  processMediaUploadQueue,
} from '../services/githubMediaSync';
import {
  clearCommittedMediaQueue,
  getLocalMediaTotalBytes,
  loadMediaQueue,
} from '../storage';
import { useApp } from './AppContext';

export interface MediaUploadStats {
  total: number;
  done: number;
  pending: number;
  errors: number;
  skippedDuplicates: number;
  currentBatch: number;
  totalBatches: number;
  totalQueueBytes: number;
  remoteMediaBytes: number;
  localMediaBytes: number;
  filesPerMin: number | null;
  running: boolean;
  paused: boolean;
  errorMessage: string | null;
  nearSizeLimit: boolean;
}

interface MediaUploadContextValue {
  stats: MediaUploadStats;
  refreshQueue: () => Promise<MediaQueueItem[]>;
  startUpload: () => Promise<void>;
  pauseUpload: () => void;
  clearCompleted: () => Promise<void>;
}

const MediaUploadContext = createContext<MediaUploadContextValue | null>(null);

export const MediaUploadProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { ready, syncConfig, showToast, triggerSyncDirty } = useApp();

  const [queueItems, setQueueItems] = useState<MediaQueueItem[]>([]);
  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [skippedDuplicates, setSkippedDuplicates] = useState(0);
  const [currentBatch, setCurrentBatch] = useState(0);
  const [totalBatches, setTotalBatches] = useState(0);
  const [remoteMediaBytes, setRemoteMediaBytes] = useState(0);
  const [localMediaBytes, setLocalMediaBytes] = useState(0);
  const [filesPerMin, setFilesPerMin] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const pauseRequestedRef = useRef(false);
  const runningRef = useRef(false);
  const startTimeRef = useRef<number | null>(null);
  const startDoneRef = useRef(0);

  const refreshQueue = useCallback(async (): Promise<MediaQueueItem[]> => {
    const [items, localBytes] = await Promise.all([
      loadMediaQueue(),
      getLocalMediaTotalBytes(),
    ]);
    setQueueItems(items);
    setLocalMediaBytes(localBytes);
    return items;
  }, []);

  useEffect(() => {
    if (!ready) return;
    void refreshQueue();
  }, [ready, refreshQueue]);

  const applyUpdatedItems = useCallback((updated: MediaQueueItem[]) => {
    setQueueItems((prev) => {
      const map = new Map(prev.map((i) => [i.sha256, i]));
      for (const u of updated) map.set(u.sha256, u);
      return Array.from(map.values());
    });
  }, []);

  const pauseUpload = useCallback(() => {
    pauseRequestedRef.current = true;
    setPaused(true);
  }, []);

  const startUpload = useCallback(async () => {
    if (runningRef.current) return;
    if (!syncConfig?.token || !syncConfig.owner || !syncConfig.repo) {
      setErrorMessage('Подключите GitHub в разделе «Синхронизация GitHub» для выгрузки медиа.');
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorMessage('Нет сети. Очередь медиа сохранена и продолжится при подключении.');
      setPaused(true);
      return;
    }

    const items = await refreshQueue();
    const pendingCount = items.filter((i) => i.status !== 'committed').length;
    if (pendingCount === 0) {
      setErrorMessage(null);
      setPaused(false);
      return;
    }

    pauseRequestedRef.current = false;
    runningRef.current = true;
    setRunning(true);
    setPaused(false);
    setErrorMessage(null);
    startTimeRef.current = Date.now();
    startDoneRef.current = items.filter((i) => i.status === 'committed').length;

    try {
      const res = await processMediaUploadQueue(syncConfig, items, {
        shouldPause: () => pauseRequestedRef.current,
        onItemsUpdated: applyUpdatedItems,
        onProgress: (p) => {
          setCurrentBatch(p.currentBatch);
          setTotalBatches(p.totalBatches);
          setSkippedDuplicates(p.skippedDuplicates);
          setRemoteMediaBytes(p.remoteMediaBytes);

          if (startTimeRef.current) {
            const elapsedMin = Math.max(0.05, (Date.now() - startTimeRef.current) / 60_000);
            const deltaDone = Math.max(0, p.done - startDoneRef.current);
            setFilesPerMin(Math.round(deltaDone / elapsedMin));
          }
        },
        onCommitDone: () => {
          triggerSyncDirty();
        },
      });

      setRemoteMediaBytes(res.remoteMediaBytes);
      if (res.paused) {
        setPaused(true);
        showToast('Выгрузка медиа поставлена на паузу');
      } else {
        setPaused(false);
        setFilesPerMin(null);
        await refreshQueue();
        if (res.committedCount > 0) {
          showToast(
            res.skippedDuplicates > 0
              ? `Медиа выгружено (${res.committedCount}, пропущено дублей: ${res.skippedDuplicates})`
              : `Медиа выгружено в GitHub: ${res.committedCount}`,
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка выгрузки медиафайлов.';
      setErrorMessage(msg);
      setPaused(true);
    } finally {
      runningRef.current = false;
      setRunning(false);
      void refreshQueue();
    }
  }, [syncConfig, refreshQueue, applyUpdatedItems, showToast, triggerSyncDirty]);

  const clearCompleted = useCallback(async () => {
    await clearCommittedMediaQueue();
    await refreshQueue();
  }, [refreshQueue]);

  const stats = useMemo<MediaUploadStats>(() => {
    const total = queueItems.length;
    const done = queueItems.filter((i) => i.status === 'committed').length;
    const errors = queueItems.filter((i) => i.status === 'error').length;
    const pending = total - done;
    const totalQueueBytes = queueItems.reduce((sum, i) => sum + i.size, 0);
    const maxMediaBytes = Math.max(remoteMediaBytes, localMediaBytes);
    const nearSizeLimit = maxMediaBytes >= MEDIA_SIZE_SOFT_LIMIT_BYTES * 0.8;

    return {
      total,
      done,
      pending,
      errors,
      skippedDuplicates,
      currentBatch,
      totalBatches,
      totalQueueBytes,
      remoteMediaBytes,
      localMediaBytes,
      filesPerMin,
      running,
      paused,
      errorMessage,
      nearSizeLimit,
    };
  }, [
    queueItems,
    skippedDuplicates,
    currentBatch,
    totalBatches,
    remoteMediaBytes,
    localMediaBytes,
    filesPerMin,
    running,
    paused,
    errorMessage,
  ]);

  const value = useMemo<MediaUploadContextValue>(
    () => ({
      stats,
      refreshQueue,
      startUpload,
      pauseUpload,
      clearCompleted,
    }),
    [stats, refreshQueue, startUpload, pauseUpload, clearCompleted],
  );

  return (
    <MediaUploadContext.Provider value={value}>{children}</MediaUploadContext.Provider>
  );
};

export function useMediaUpload(): MediaUploadContextValue {
  const ctx = useContext(MediaUploadContext);
  if (!ctx) throw new Error('useMediaUpload must be used inside MediaUploadProvider');
  return ctx;
}
