import type { MediaQueueItem, SyncConfig } from '../core';
import { getMediaBlob, saveMediaBlob, updateMediaQueueItems } from '../storage';
import { GitHubSyncError, getRemoteHeadCommit } from './githubSync';

const API_BASE = 'https://api.github.com';
const MEDIA_CONCURRENCY = 3;
const BATCH_COMMIT_SIZE = 30; // пакеты по 25–50 файлов на один коммит
const MAX_RATE_RETRIES = 4;
const MAX_422_RETRIES = 3;

export const MEDIA_SIZE_SOFT_LIMIT_BYTES = 500 * 1024 * 1024;

function encodeSegment(value: string): string {
  return encodeURIComponent(value.trim());
}

function encodeBranchRef(branch: string): string {
  return branch
    .trim()
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

function encodeRepoPath(path: string): string {
  return path
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

function repoBasePath(config: Pick<SyncConfig, 'owner' | 'repo'>): string {
  return `/repos/${encodeSegment(config.owner)}/${encodeSegment(config.repo)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function parseRetryAfterMs(response: Response): number | null {
  const retryAfter = response.headers.get('Retry-After');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Date.now() + seconds * 1000;
    }
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs) && dateMs > Date.now()) {
      return dateMs;
    }
  }
  const resetHeader = response.headers.get('X-RateLimit-Reset');
  const remaining = response.headers.get('X-RateLimit-Remaining');
  if (remaining === '0' && resetHeader) {
    const epochSec = Number(resetHeader);
    if (Number.isFinite(epochSec)) {
      return Math.max(Date.now() + 1000, epochSec * 1000);
    }
  }
  return null;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx]);
    }
  });
  await Promise.all(workers);
}

async function mediaJsonRequest<T>(
  config: Pick<SyncConfig, 'owner' | 'repo' | 'token'>,
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH';
    body?: unknown;
    onRateLimit?: (retryAtMs: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const url = `${API_BASE}${path}`;
  const method = options.method ?? 'GET';

  for (let attempt = 0; attempt <= MAX_RATE_RETRIES; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        signal: options.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${config.token.trim()}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      throw new GitHubSyncError(
        'network',
        'Нет связи с GitHub API. Очередь медиа сохранена и продолжится при появлении сети.',
      );
    }

    if (response.ok) {
      return (await response.json()) as T;
    }

    const status = response.status;
    if (status === 401) {
      throw new GitHubSyncError(
        'unauthorized',
        'Неверный или истёкший токен GitHub (401).',
        { status },
      );
    }
    if (status === 429 || (status === 403 && parseRetryAfterMs(response) !== null)) {
      const retryAtMs =
        parseRetryAfterMs(response) ?? Date.now() + Math.min(30_000, 1500 * Math.pow(2, attempt));
      options.onRateLimit?.(retryAtMs);
      const waitMs = retryAtMs - Date.now();
      if (attempt < MAX_RATE_RETRIES && waitMs <= 15_000) {
        await sleep(Math.max(400, waitMs));
        continue;
      }
      throw new GitHubSyncError(
        'rate_limit',
        'Превышен лимит запросов GitHub API при выгрузке медиа. Нажмите «Продолжить» чуть позже.',
        { status, retryAtMs },
      );
    }
    if (status === 403) {
      throw new GitHubSyncError(
        'forbidden',
        'Недостаточно прав токена для записи в media/ (403). Проверьте Contents: Read and write.',
        { status },
      );
    }
    if (status === 422) {
      throw new GitHubSyncError(
        'conflict_422',
        'Ветка обновилась параллельно (422). Повтор коммита медиа…',
        { status },
      );
    }
    throw new GitHubSyncError(
      'unknown',
      `Ошибка выгрузки медиа (${status}).`,
      { status },
    );
  }

  throw new GitHubSyncError('unknown', 'Не удалось выполнить запрос выгрузки медиа.');
}

interface TreeResponse {
  sha: string;
  tree: Array<{ path: string; type: 'blob' | 'tree'; sha: string; size?: number }>;
  truncated?: boolean;
}

export interface RemoteMediaTreeInfo {
  existingHashes: Set<string>;
  existingPathToSha: Map<string, string>;
  totalMediaBytes: number;
  truncated: boolean;
}

const MEDIA_PATH_SHA_REGEX = /^media\/[a-f0-9]{2}\/([a-f0-9]{64})\.[a-z0-9]+$/i;

/**
 * 1 запрос GET /git/trees/{remoteTreeSha}?recursive=1 для получения всех уже загруженных хэшей в media/.
 */
export async function fetchRemoteMediaTreeInfo(
  config: Pick<SyncConfig, 'owner' | 'repo' | 'token'>,
  remoteTreeSha: string,
  onRateLimit?: (retryAtMs: number) => void,
): Promise<RemoteMediaTreeInfo> {
  const base = repoBasePath(config);
  const tree = await mediaJsonRequest<TreeResponse>(
    config,
    `${base}/git/trees/${remoteTreeSha}?recursive=1`,
    { onRateLimit },
  );

  const existingHashes = new Set<string>();
  const existingPathToSha = new Map<string, string>();
  let totalMediaBytes = 0;

  for (const entry of tree.tree) {
    if (entry.type !== 'blob' || !entry.path.startsWith('media/')) continue;
    existingPathToSha.set(entry.path, entry.sha);
    totalMediaBytes += entry.size ?? 0;
    const match = MEDIA_PATH_SHA_REGEX.exec(entry.path);
    if (match) {
      existingHashes.add(match[1].toLowerCase());
    }
  }

  return {
    existingHashes,
    existingPathToSha,
    totalMediaBytes,
    truncated: Boolean(tree.truncated),
  };
}

export interface MediaBatchProgress {
  done: number;
  total: number;
  currentBatch: number;
  totalBatches: number;
  skippedDuplicates: number;
  remoteMediaBytes: number;
  commitSha?: string;
}

/**
 * Пакетная выгрузка очереди `media_queue` в GitHub через Git Data API:
 * - 1 предварительный запрос дерева для пропуска уже существующих SHA-256
 * - пакеты по 30 файлов на 1 коммит
 * - параллелизм POST /git/blobs = 3
 * - статусы pending -> blob_uploaded -> committed в IndexedDB
 * - мгновенная поддержка паузы/возобновления и повторов 422
 */
export async function processMediaUploadQueue(
  config: Pick<SyncConfig, 'owner' | 'repo' | 'branch' | 'token'>,
  queueItems: MediaQueueItem[],
  opts: {
    shouldPause: () => boolean;
    onProgress: (progress: MediaBatchProgress) => void;
    onItemsUpdated: (items: MediaQueueItem[]) => void;
    onRateLimit?: (retryAtMs: number) => void;
    onCommitDone?: (commitSha: string) => void;
  },
): Promise<{
  paused: boolean;
  committedCount: number;
  skippedDuplicates: number;
  remoteMediaBytes: number;
}> {
  const actionable = queueItems.filter((i) => i.status !== 'committed');
  if (actionable.length === 0) {
    return { paused: false, committedCount: 0, skippedDuplicates: 0, remoteMediaBytes: 0 };
  }

  const base = repoBasePath(config);
  const head = await getRemoteHeadCommit(config, opts.onRateLimit);
  const treeInfo = await fetchRemoteMediaTreeInfo(config, head.treeSha, opts.onRateLimit);

  // Отмечаем дубликаты, которые уже есть на GitHub
  const toCommit: MediaQueueItem[] = [];
  const alreadyRemote: MediaQueueItem[] = [];
  let remoteMediaBytes = treeInfo.totalMediaBytes;

  for (const item of actionable) {
    if (treeInfo.existingHashes.has(item.sha256.toLowerCase())) {
      const updated: MediaQueueItem = {
        ...item,
        status: 'committed',
        gitBlobSha: treeInfo.existingPathToSha.get(item.path) ?? item.gitBlobSha,
        lastError: null,
        updatedAt: Date.now(),
      };
      alreadyRemote.push(updated);
    } else {
      toCommit.push(item);
    }
  }

  if (alreadyRemote.length > 0) {
    await updateMediaQueueItems(alreadyRemote);
    opts.onItemsUpdated(alreadyRemote);
  }

  const total = queueItems.length;
  let done = queueItems.filter((i) => i.status === 'committed').length + alreadyRemote.length;
  let committedCount = alreadyRemote.length;
  const skippedDuplicates = alreadyRemote.length;

  const totalBatches = Math.max(1, Math.ceil(toCommit.length / BATCH_COMMIT_SIZE));
  opts.onProgress({
    done,
    total,
    currentBatch: 0,
    totalBatches,
    skippedDuplicates,
    remoteMediaBytes,
  });

  for (let bIdx = 0; bIdx < toCommit.length; bIdx += BATCH_COMMIT_SIZE) {
    if (opts.shouldPause()) {
      return { paused: true, committedCount, skippedDuplicates, remoteMediaBytes };
    }

    const batchNum = Math.floor(bIdx / BATCH_COMMIT_SIZE) + 1;
    const batch = toCommit.slice(bIdx, bIdx + BATCH_COMMIT_SIZE);
    const uploadedInBatch: MediaQueueItem[] = [];

    // 1. Загружаем blob-ы только для файлов в статусе pending / error
    await runWithConcurrency(batch, MEDIA_CONCURRENCY, async (item) => {
      if (opts.shouldPause()) return;

      if (item.status === 'blob_uploaded' && item.gitBlobSha) {
        uploadedInBatch.push(item);
        return;
      }

      const blob = await getMediaBlob(item.sha256);
      if (!blob) {
        const failed: MediaQueueItem = {
          ...item,
          status: 'error',
          retries: item.retries + 1,
          lastError: 'Локальный файл отсутствует в IndexedDB.',
          updatedAt: Date.now(),
        };
        await updateMediaQueueItems([failed]);
        opts.onItemsUpdated([failed]);
        return;
      }

      const base64 = await blobToBase64(blob);
      const created = await mediaJsonRequest<{ sha: string }>(
        config,
        `${base}/git/blobs`,
        {
          method: 'POST',
          body: { content: base64, encoding: 'base64' },
          onRateLimit: opts.onRateLimit,
        },
      );

      const nextItem: MediaQueueItem = {
        ...item,
        status: 'blob_uploaded',
        gitBlobSha: created.sha,
        lastError: null,
        updatedAt: Date.now(),
      };
      await updateMediaQueueItems([nextItem]);
      opts.onItemsUpdated([nextItem]);
      uploadedInBatch.push(nextItem);
    });

    if (opts.shouldPause()) {
      return { paused: true, committedCount, skippedDuplicates, remoteMediaBytes };
    }

    if (uploadedInBatch.length === 0) {
      continue;
    }

    // 2. Атомарно коммитим пакет в ветку (повтор при 422 до 3 раз без повторной заливки blob-ов)
    const treeEntries = uploadedInBatch.map((item) => ({
      path: item.path,
      mode: '100644' as const,
      type: 'blob' as const,
      sha: item.gitBlobSha!,
    }));

    let commitSha: string | null = null;
    for (let attempt = 0; attempt < MAX_422_RETRIES; attempt++) {
      const freshHead = await getRemoteHeadCommit(config, opts.onRateLimit);
      try {
        const newTree = await mediaJsonRequest<{ sha: string }>(
          config,
          `${base}/git/trees`,
          {
            method: 'POST',
            body: {
              base_tree: freshHead.treeSha,
              tree: treeEntries,
            },
            onRateLimit: opts.onRateLimit,
          },
        );

        const newCommit = await mediaJsonRequest<{ sha: string }>(
          config,
          `${base}/git/commits`,
          {
            method: 'POST',
            body: {
              message: `media: batch ${batchNum}/${totalBatches} (${uploadedInBatch.length} files)`,
              tree: newTree.sha,
              parents: [freshHead.commitSha],
            },
            onRateLimit: opts.onRateLimit,
          },
        );

        await mediaJsonRequest(
          config,
          `${base}/git/refs/heads/${encodeBranchRef(config.branch)}`,
          {
            method: 'PATCH',
            body: { sha: newCommit.sha, force: false },
            onRateLimit: opts.onRateLimit,
          },
        );

        commitSha = newCommit.sha;
        break;
      } catch (err) {
        if (err instanceof GitHubSyncError && err.code === 'conflict_422' && attempt < MAX_422_RETRIES - 1) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }

    if (commitSha) {
      const committedItems: MediaQueueItem[] = uploadedInBatch.map((item) => ({
        ...item,
        status: 'committed',
        lastError: null,
        updatedAt: Date.now(),
      }));
      await updateMediaQueueItems(committedItems);
      opts.onItemsUpdated(committedItems);

      committedCount += committedItems.length;
      done += committedItems.length;
      remoteMediaBytes += committedItems.reduce((sum, i) => sum + i.size, 0);
      opts.onCommitDone?.(commitSha);

      opts.onProgress({
        done,
        total,
        currentBatch: batchNum,
        totalBatches,
        skippedDuplicates,
        remoteMediaBytes,
        commitSha,
      });
    }
  }

  return { paused: false, committedCount, skippedDuplicates, remoteMediaBytes };
}

/**
 * Докачивает отсутствующий медиафайл из приватного репозитория GitHub на втором устройстве
 * и кэширует его в локальном IndexedDB.
 */
export async function downloadMediaFromGitHub(
  config: Pick<SyncConfig, 'owner' | 'repo' | 'branch' | 'token'>,
  repoPath: string,
  sha256: string,
  mimeType: string,
  onRateLimit?: (retryAtMs: number) => void,
): Promise<Blob | null> {
  if (!repoPath.startsWith('media/') || repoPath.includes('..')) {
    return null;
  }

  const base = repoBasePath(config);
  const url = `${API_BASE}${base}/contents/${encodeRepoPath(repoPath)}?ref=${encodeURIComponent(config.branch.trim())}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github.raw',
        Authorization: `Bearer ${config.token.trim()}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch {
    return null;
  }

  if (response.status === 429 || response.status === 403) {
    const retry = parseRetryAfterMs(response);
    if (retry) onRateLimit?.(retry);
    return null;
  }

  if (!response.ok) return null;

  const rawBuf = await response.arrayBuffer();
  const blob = new Blob([rawBuf], { type: mimeType || 'application/octet-stream' });

  await saveMediaBlob(
    {
      sha256,
      path: repoPath,
      mimeType: blob.type,
      size: blob.size,
      originalName: repoPath.split('/').pop() ?? `${sha256}.bin`,
      createdAt: Date.now(),
    },
    blob,
  );

  return blob;
}
