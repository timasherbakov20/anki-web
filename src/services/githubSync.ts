import {
  SCHEMA_VERSION,
  base64ToUtf8,
  isSyncDataPath,
  parseSyncFilesMap,
  type MetaDocument,
  type RepositoryDataSnapshot,
  type SyncConfig,
} from '../core';
import { recordDiagnosticError } from './diagnostics';

const API_BASE = 'https://api.github.com';
const MAX_CONCURRENCY = 3;
const MAX_RATE_RETRIES = 3;

export type GitHubErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limit'
  | 'conflict_422'
  | 'schema_mismatch'
  | 'network'
  | 'unknown';

export class GitHubSyncError extends Error {
  readonly code: GitHubErrorCode;
  readonly status?: number;
  readonly retryAtMs?: number;

  constructor(
    code: GitHubErrorCode,
    message: string,
    opts?: { status?: number; retryAtMs?: number },
  ) {
    super(message);
    this.name = 'GitHubSyncError';
    this.code = code;
    this.status = opts?.status;
    this.retryAtMs = opts?.retryAtMs;
  }
}

export interface VerifyResult {
  repoFullName: string;
  defaultBranch: string;
  branchExists: boolean;
  branchCommitSha: string | null;
  hasRemoteData: boolean;
  remoteMeta: MetaDocument | null;
  permissions?: { push?: boolean; pull?: boolean };
}

export interface RemotePullResult {
  commitSha: string;
  treeSha: string;
  files: Record<string, string>;
  snapshot: RepositoryDataSnapshot;
  incremental: boolean;
}

interface GitHubRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH';
  body?: unknown;
  onRateLimit?: (retryAtMs: number) => void;
}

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

function decodeBase64Utf8(base64: string): string {
  return base64ToUtf8(base64);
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  const runner = async () => {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current]);
    }
  };

  const count = Math.min(limit, Math.max(1, items.length));
  await Promise.all(Array.from({ length: count }, () => runner()));
  return results;
}

function assertConfigValid(config: Pick<SyncConfig, 'owner' | 'repo' | 'branch' | 'token'>): void {
  if (!config.owner.trim() || !config.repo.trim() || !config.branch.trim() || !config.token.trim()) {
    throw new GitHubSyncError(
      'unauthorized',
      'Заполните owner, repo, branch и Fine-grained PAT.',
    );
  }
}

async function githubRequest<T>(
  config: Pick<SyncConfig, 'owner' | 'repo' | 'token'>,
  path: string,
  options: GitHubRequestOptions = {},
): Promise<T> {
  const url = `${API_BASE}${path}`;
  const method = options.method ?? 'GET';

  for (let attempt = 0; attempt <= MAX_RATE_RETRIES; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${config.token.trim()}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      void recordDiagnosticError({
        stage: 'sync',
        url,
        message: 'Нет связи с GitHub API.',
        details: err instanceof Error ? err.message : String(err),
      });
      throw new GitHubSyncError(
        'network',
        'Нет связи с GitHub API. Изменения сохранены локально и отправятся позже.',
      );
    }

    if (response.ok) {
      return (await response.json()) as T;
    }

    const status = response.status;
    if (status === 401) {
      void recordDiagnosticError({
        stage: 'sync',
        status,
        url,
        message: 'Неверный или истёкший токен GitHub (401).',
      });
      throw new GitHubSyncError(
        'unauthorized',
        'Неверный или истёкший токен GitHub (401). Проверьте Fine-grained PAT.',
        { status },
      );
    }

    if (status === 429 || (status === 403 && parseRetryAfterMs(response) !== null)) {
      const retryAtMs =
        parseRetryAfterMs(response) ?? Date.now() + Math.min(30_000, 1500 * Math.pow(2, attempt));
      options.onRateLimit?.(retryAtMs);
      const waitMs = retryAtMs - Date.now();
      if (attempt < MAX_RATE_RETRIES && waitMs <= 12_000) {
        await sleep(Math.max(400, waitMs));
        continue;
      }
      void recordDiagnosticError({
        stage: 'sync',
        status,
        url,
        message: 'Превышен лимит запросов GitHub API.',
      });
      throw new GitHubSyncError(
        'rate_limit',
        'Превышен лимит запросов GitHub API. Повторите попытку после окончания отсчёта.',
        { status, retryAtMs },
      );
    }

    if (status === 403) {
      void recordDiagnosticError({
        stage: 'sync',
        status,
        url,
        message: 'Недостаточно прав у токена (403).',
      });
      throw new GitHubSyncError(
        'forbidden',
        'Недостаточно прав у токена (403). Выдайте Contents: Read and write для выбранного репозитория.',
        { status },
      );
    }

    if (status === 404) {
      void recordDiagnosticError({
        stage: 'sync',
        status,
        url,
        message: 'Ресурс GitHub не найден (404).',
      });
      throw new GitHubSyncError(
        'not_found',
        'Репозиторий, ветка или файл не найдены (404). Проверьте owner, repo и branch.',
        { status },
      );
    }

    if (status === 422) {
      throw new GitHubSyncError(
        'conflict_422',
        'Удалённая ветка обновилась другим устройством (422). Выполняется повторное слияние.',
        { status },
      );
    }

    void recordDiagnosticError({
      stage: 'sync',
      status,
      url,
      message: `Ошибка GitHub API (${status}).`,
    });
    throw new GitHubSyncError(
      'unknown',
      `Ошибка GitHub API (${status}). Повторите синхронизацию позже.`,
      { status },
    );
  }

  throw new GitHubSyncError('unknown', 'Не удалось выполнить запрос к GitHub API.');
}

interface RepoResponse {
  full_name: string;
  default_branch: string;
  permissions?: { push?: boolean; pull?: boolean };
}

interface RefResponse {
  object: { sha: string; type: string };
}

interface CommitResponse {
  sha: string;
  tree: { sha: string };
}

interface TreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree';
  sha: string;
  size?: number;
}

interface TreeResponse {
  sha: string;
  tree: TreeEntry[];
  truncated?: boolean;
}

interface BlobResponse {
  sha: string;
  content: string;
  encoding: string;
}

interface CompareResponse {
  status: 'identical' | 'ahead' | 'behind' | 'diverged';
  files?: Array<{
    filename: string;
    status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
    sha?: string;
    previous_filename?: string;
  }>;
}

function repoBasePath(config: Pick<SyncConfig, 'owner' | 'repo'>): string {
  return `/repos/${encodeSegment(config.owner)}/${encodeSegment(config.repo)}`;
}

/**
 * Проверяет токен, доступ к репозиторию, ветке и наличие `data/meta.json`.
 */
export async function verifyGitHubConnection(
  config: Pick<SyncConfig, 'owner' | 'repo' | 'branch' | 'token'>,
  onRateLimit?: (retryAtMs: number) => void,
): Promise<VerifyResult> {
  assertConfigValid(config);
  const base = repoBasePath(config);

  const repo = await githubRequest<RepoResponse>(config, base, { onRateLimit });

  let branchRef: RefResponse | null = null;
  try {
    branchRef = await githubRequest<RefResponse>(
      config,
      `${base}/git/refs/heads/${encodeBranchRef(config.branch)}`,
      { onRateLimit },
    );
  } catch (err) {
    if (err instanceof GitHubSyncError && err.code === 'not_found') {
      throw new GitHubSyncError(
        'not_found',
        `Ветка «${config.branch}» не найдена в репозитории ${repo.full_name}.`,
        { status: 404 },
      );
    }
    throw err;
  }

  const commit = await githubRequest<CommitResponse>(
    config,
    `${base}/git/commits/${branchRef.object.sha}`,
    { onRateLimit },
  );

  const tree = await githubRequest<TreeResponse>(
    config,
    `${base}/git/trees/${commit.tree.sha}?recursive=1`,
    { onRateLimit },
  );

  if (tree.truncated) {
    void recordDiagnosticError({
      stage: 'sync',
      url: `${API_BASE}${base}/git/trees/${commit.tree.sha}?recursive=1`,
      message: 'Дерево репозитория GitHub усечено (truncated=true). Репозиторий содержит слишком много файлов.',
    });
  }

  const metaEntry = tree.tree.find((item) => item.type === 'blob' && item.path === 'data/meta.json');
  let remoteMeta: MetaDocument | null = null;
  if (metaEntry) {
    const blob = await githubRequest<BlobResponse>(
      config,
      `${base}/git/blobs/${metaEntry.sha}`,
      { onRateLimit },
    );
    remoteMeta = JSON.parse(decodeBase64Utf8(blob.content)) as MetaDocument;
  }

  return {
    repoFullName: repo.full_name,
    defaultBranch: repo.default_branch,
    branchExists: true,
    branchCommitSha: branchRef.object.sha,
    hasRemoteData: Boolean(metaEntry),
    remoteMeta,
    permissions: repo.permissions,
  };
}

export async function getRemoteHeadCommit(
  config: Pick<SyncConfig, 'owner' | 'repo' | 'branch' | 'token'>,
  onRateLimit?: (retryAtMs: number) => void,
): Promise<{ commitSha: string; treeSha: string }> {
  assertConfigValid(config);
  const base = repoBasePath(config);
  const ref = await githubRequest<RefResponse>(
    config,
    `${base}/git/refs/heads/${encodeBranchRef(config.branch)}`,
    { onRateLimit },
  );
  const commit = await githubRequest<CommitResponse>(
    config,
    `${base}/git/commits/${ref.object.sha}`,
    { onRateLimit },
  );
  return { commitSha: commit.sha, treeSha: commit.tree.sha };
}

/**
 * Скачивает удалённый снимок через Git Data API.
 * Использует инкрементальный `GET /compare/{lastSynced}...{remote}` если переданы `lastSyncedCommitSha` и `baseFiles`;
 * иначе (или при расхождении истории) загружает полное дерево `data/**`.
 */
export async function pullRemoteSnapshot(
  config: Pick<SyncConfig, 'owner' | 'repo' | 'branch' | 'token'>,
  headCommitSha: string,
  headTreeSha: string,
  lastSyncedCommitSha: string | null,
  baseFiles: Record<string, string> | null,
  onRateLimit?: (retryAtMs: number) => void,
): Promise<RemotePullResult> {
  const base = repoBasePath(config);
  let files: Record<string, string> = {};
  let incremental = false;

  if (lastSyncedCommitSha && baseFiles && lastSyncedCommitSha !== headCommitSha) {
    try {
      const compare = await githubRequest<CompareResponse>(
        config,
        `${base}/compare/${encodeURIComponent(lastSyncedCommitSha)}...${encodeURIComponent(headCommitSha)}`,
        { onRateLimit },
      );

      if (
        compare.files &&
        compare.status !== 'diverged' &&
        compare.files.length <= 250
      ) {
        files = { ...baseFiles };
        const toFetch: Array<{ path: string; sha: string }> = [];

        for (const f of compare.files) {
          if (f.previous_filename && isSyncDataPath(f.previous_filename)) {
            delete files[f.previous_filename];
          }
          if (!isSyncDataPath(f.filename)) continue;

          if (f.status === 'removed') {
            delete files[f.filename];
          } else if (f.sha) {
            toFetch.push({ path: f.filename, sha: f.sha });
          } else {
            // fallback to full tree if sha missing
            throw new Error('fallback-full-tree');
          }
        }

        await runWithConcurrency(toFetch, MAX_CONCURRENCY, async (item) => {
          const blob = await githubRequest<BlobResponse>(
            config,
            `${base}/git/blobs/${item.sha}`,
            { onRateLimit },
          );
          files[item.path] = decodeBase64Utf8(blob.content);
        });

        incremental = true;
      }
    } catch {
      incremental = false;
    }
  }

  if (!incremental) {
    const tree = await githubRequest<TreeResponse>(
      config,
      `${base}/git/trees/${headTreeSha}?recursive=1`,
      { onRateLimit },
    );
    if (tree.truncated) {
      void recordDiagnosticError({
        stage: 'sync',
        url: `${API_BASE}${base}/git/trees/${headTreeSha}?recursive=1`,
        message: 'Дерево репозитория усечено (truncated=true) при полной загрузке данных.',
      });
    }
    const dataBlobs = tree.tree.filter((t) => t.type === 'blob' && isSyncDataPath(t.path));
    files = {};

    await runWithConcurrency(dataBlobs, MAX_CONCURRENCY, async (entry) => {
      const blob = await githubRequest<BlobResponse>(
        config,
        `${base}/git/blobs/${entry.sha}`,
        { onRateLimit },
      );
      files[entry.path] = decodeBase64Utf8(blob.content);
    });
  }

  if (!files['data/meta.json']) {
    throw new GitHubSyncError('not_found', 'В удалённом репозитории отсутствует data/meta.json.');
  }

  const remoteMeta = JSON.parse(files['data/meta.json']) as MetaDocument;
  if ((remoteMeta.schemaVersion ?? 1) > SCHEMA_VERSION) {
    throw new GitHubSyncError(
      'schema_mismatch',
      `Удалённая схема (v${remoteMeta.schemaVersion}) новее поддерживаемой (v${SCHEMA_VERSION}). Обновите приложение перед синхронизацией.`,
    );
  }

  const snapshot = parseSyncFilesMap(files);
  return {
    commitSha: headCommitSha,
    treeSha: headTreeSha,
    files,
    snapshot,
    incremental,
  };
}

/**
 * Атомарно коммитит изменённые и удалённые JSON-файлы через Git Data API:
 * POST /git/blobs -> POST /git/trees (base_tree) -> POST /git/commits -> PATCH /git/refs/heads/{branch} (force: false).
 */
export async function pushAtomicCommit(
  config: Pick<SyncConfig, 'owner' | 'repo' | 'branch' | 'token'>,
  parentCommitSha: string,
  baseTreeSha: string,
  changedFiles: Array<{ path: string; content: string }>,
  deletedPaths: string[],
  commitMessage: string,
  onRateLimit?: (retryAtMs: number) => void,
): Promise<{ commitSha: string; treeSha: string }> {
  assertConfigValid(config);
  const base = repoBasePath(config);

  const createdBlobs = await runWithConcurrency(
    changedFiles,
    MAX_CONCURRENCY,
    async (file) => {
      const blob = await githubRequest<{ sha: string }>(
        config,
        `${base}/git/blobs`,
        {
          method: 'POST',
          body: { content: file.content, encoding: 'utf-8' },
          onRateLimit,
        },
      );
      return { path: file.path, sha: blob.sha };
    },
  );

  const treeItems: Array<{
    path: string;
    mode: '100644';
    type: 'blob';
    sha: string | null;
  }> = [
    ...createdBlobs.map((b) => ({
      path: b.path,
      mode: '100644' as const,
      type: 'blob' as const,
      sha: b.sha,
    })),
    ...deletedPaths.map((path) => ({
      path,
      mode: '100644' as const,
      type: 'blob' as const,
      sha: null,
    })),
  ];

  const newTree = await githubRequest<{ sha: string }>(
    config,
    `${base}/git/trees`,
    {
      method: 'POST',
      body: {
        base_tree: baseTreeSha,
        tree: treeItems,
      },
      onRateLimit,
    },
  );

  const newCommit = await githubRequest<CommitResponse>(
    config,
    `${base}/git/commits`,
    {
      method: 'POST',
      body: {
        message: commitMessage,
        tree: newTree.sha,
        parents: [parentCommitSha],
      },
      onRateLimit,
    },
  );

  await githubRequest<RefResponse>(
    config,
    `${base}/git/refs/heads/${encodeBranchRef(config.branch)}`,
    {
      method: 'PATCH',
      body: {
        sha: newCommit.sha,
        force: false,
      },
      onRateLimit,
    },
  );

  return { commitSha: newCommit.sha, treeSha: newTree.sha };
}
