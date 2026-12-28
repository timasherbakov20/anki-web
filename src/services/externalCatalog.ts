import {
  LARGE_APKG_WARNING_BYTES,
  buildRawGitHubUrl,
  extractApkgFilenameFromUrl,
  formatRateLimitCountdown,
  hasZipSignature,
  isGitLfsPointer,
  validateApkgDownloadUrl,
} from '../core';
import { getExternalCache, setExternalCache } from '../storage';

export const EXTERNAL_CACHE_TTL_MS = 25 * 60 * 1000; // 25 минут

export type GitHubSearchSort = 'stars' | 'updated';

export interface GitHubRepoItem {
  id: number;
  fullName: string;
  owner: string;
  name: string;
  description: string;
  htmlUrl: string;
  defaultBranch: string;
  stars: number;
  updatedAt: string;
  language: string | null;
}

export interface GitHubRateLimitInfo {
  remaining: number | null;
  resetAtMs: number | null;
}

export interface GitHubSearchResult {
  items: GitHubRepoItem[];
  totalCount: number;
  fromCache: boolean;
  rateLimit: GitHubRateLimitInfo;
}

export interface RepoApkgFile {
  path: string;
  size: number | null;
  rawUrl: string;
  blobUrl: string;
}

export interface RepoIndexJsonFile {
  path: string;
  rawUrl: string;
  blobUrl: string;
}

export interface RepoReleaseAsset {
  name: string;
  size: number;
  downloadUrl: string;
  releaseTag: string;
  releaseUrl: string;
}

export interface RepoInspectionResult {
  apkgFiles: RepoApkgFile[];
  indexJsonFiles: RepoIndexJsonFile[];
  releaseAssets: RepoReleaseAsset[];
  usedContentsFallback: boolean;
  treeTruncated: boolean;
  fromCache: boolean;
  rateLimit: GitHubRateLimitInfo;
}

export class GitHubRateLimitError extends Error {
  public readonly resetAtMs: number | null;
  public readonly remaining: number | null;

  constructor(message: string, resetAtMs: number | null, remaining: number | null) {
    super(message);
    this.name = 'GitHubRateLimitError';
    this.resetAtMs = resetAtMs;
    this.remaining = remaining;
  }
}

function parseRateLimitHeaders(headers: Headers): GitHubRateLimitInfo {
  const remRaw = headers.get('x-ratelimit-remaining');
  const resetRaw = headers.get('x-ratelimit-reset');
  const remaining = remRaw !== null ? Number.parseInt(remRaw, 10) : null;
  const resetSec = resetRaw !== null ? Number.parseInt(resetRaw, 10) : null;
  return {
    remaining: Number.isFinite(remaining) ? remaining : null,
    resetAtMs: Number.isFinite(resetSec) ? resetSec! * 1000 : null,
  };
}

/**
 * Публичный запрос к GitHub REST API строго БЕЗ Authorization/PAT-заголовков.
 */
async function publicGitHubGetJson<T>(url: string): Promise<{ data: T; rateLimit: GitHubRateLimitInfo }> {
  const resp = await fetch(url, {
    method: 'GET',
    credentials: 'omit',
    headers: {
      Accept: 'application/vnd.github+json',
    },
  });
  const rateLimit = parseRateLimitHeaders(resp.headers);

  if (resp.status === 429 || (resp.status === 403 && rateLimit.remaining === 0)) {
    const countdown = rateLimit.resetAtMs
      ? formatRateLimitCountdown(rateLimit.resetAtMs)
      : 'через несколько минут';
    throw new GitHubRateLimitError(
      `Лимит публичных запросов GitHub API исчерпан. Повторная попытка будет доступна ${countdown}. Вы можете воспользоваться вкладкой «По ссылке / AnkiWeb».`,
      rateLimit.resetAtMs,
      rateLimit.remaining,
    );
  }

  if (resp.status === 403) {
    throw new Error(
      'GitHub временно отклонил запрос (403). Попробуйте позже или импортируйте колоду по ссылке / через AnkiWeb.',
    );
  }

  if (!resp.ok) {
    throw new Error(`Ошибка ответа GitHub API (${resp.status}).`);
  }

  const data = (await resp.json()) as T;
  return { data, rateLimit };
}

interface RawGitHubSearchResponse {
  total_count: number;
  items: Array<{
    id: number;
    full_name: string;
    name: string;
    owner: { login: string };
    description: string | null;
    html_url: string;
    default_branch: string;
    stargazers_count: number;
    updated_at: string;
    language: string | null;
  }>;
}

/**
 * Поиск открытых репозиториев GitHub по теме (только Repository Search — без PAT).
 */
export async function searchGitHubRepositories(input: {
  query: string;
  includeAnkiHint: boolean;
  sort: GitHubSearchSort;
  forceRefresh?: boolean;
}): Promise<GitHubSearchResult> {
  const rawQuery = input.query.trim();
  if (!rawQuery && !input.includeAnkiHint) {
    return {
      items: [],
      totalCount: 0,
      fromCache: false,
      rateLimit: { remaining: null, resetAtMs: null },
    };
  }

  const hasAnkiWord = /\b(anki|apkg)\b/i.test(rawQuery);
  const fullQuery = input.includeAnkiHint && !hasAnkiWord
    ? rawQuery
      ? `${rawQuery} anki`
      : 'anki apkg'
    : rawQuery;

  const cacheKey = `gh_search:${input.sort}:${fullQuery.toLowerCase()}`;
  if (!input.forceRefresh) {
    const cached = await getExternalCache<GitHubSearchResult>(cacheKey);
    if (cached) {
      return { ...cached, fromCache: true };
    }
  }

  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(fullQuery)}&sort=${input.sort}&order=desc&per_page=15`;
  const { data, rateLimit } = await publicGitHubGetJson<RawGitHubSearchResponse>(url);

  const items: GitHubRepoItem[] = (data.items ?? []).map((repo) => ({
    id: repo.id,
    fullName: repo.full_name,
    owner: repo.owner?.login ?? repo.full_name.split('/')[0],
    name: repo.name,
    description: repo.description ?? '',
    htmlUrl: repo.html_url,
    defaultBranch: repo.default_branch || 'main',
    stars: repo.stargazers_count ?? 0,
    updatedAt: repo.updated_at,
    language: repo.language,
  }));

  const result: GitHubSearchResult = {
    items,
    totalCount: data.total_count ?? items.length,
    fromCache: false,
    rateLimit,
  };
  await setExternalCache(cacheKey, result, EXTERNAL_CACHE_TTL_MS);
  return result;
}

interface RawGitTreeResponse {
  truncated?: boolean;
  tree?: Array<{
    path: string;
    type: string;
    size?: number;
  }>;
}

interface RawContentItem {
  name: string;
  path: string;
  type: 'file' | 'dir' | string;
  size?: number;
}

interface RawReleaseResponse {
  tag_name?: string;
  html_url?: string;
  assets?: Array<{
    name: string;
    size: number;
    browser_download_url: string;
  }>;
}

function isLibraryIndexPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower === 'index.json' || lower.endsWith('/index.json');
}

function buildBlobUrl(owner: string, repo: string, branch: string, filePath: string): string {
  const encodedPath = filePath
    .split('/')
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join('/');
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${encodeURIComponent(branch)}/${encodedPath}`;
}

/**
 * Ленивая проверка файлов репозитория (по клику «Показать колоды»):
 * - Сначала `git/trees/{default_branch}?recursive=1`
 * - При ошибке или усечении — fallback на `GET /contents/`
 * - Дополнительно проверяет `releases/latest` на прикреплённые `.apkg`-ассеты.
 */
export async function inspectRepositoryFiles(input: {
  owner: string;
  repo: string;
  defaultBranch: string;
  forceRefresh?: boolean;
}): Promise<RepoInspectionResult> {
  const cacheKey = `gh_tree:${input.owner.toLowerCase()}/${input.repo.toLowerCase()}@${input.defaultBranch}`;
  if (!input.forceRefresh) {
    const cached = await getExternalCache<RepoInspectionResult>(cacheKey);
    if (cached) {
      return { ...cached, fromCache: true };
    }
  }

  const apkgFiles: RepoApkgFile[] = [];
  const indexJsonFiles: RepoIndexJsonFile[] = [];
  const seenApkg = new Set<string>();
  const seenIndex = new Set<string>();
  let usedContentsFallback = false;
  let treeTruncated = false;
  let rateLimit: GitHubRateLimitInfo = { remaining: null, resetAtMs: null };

  const pushFile = (filePath: string, size: number | null) => {
    const lower = filePath.toLowerCase();
    if (lower.endsWith('.apkg') && !seenApkg.has(filePath)) {
      seenApkg.add(filePath);
      apkgFiles.push({
        path: filePath,
        size,
        rawUrl: buildRawGitHubUrl(input.owner, input.repo, input.defaultBranch, filePath),
        blobUrl: buildBlobUrl(input.owner, input.repo, input.defaultBranch, filePath),
      });
    } else if (isLibraryIndexPath(filePath) && !seenIndex.has(filePath)) {
      // Отсеиваем служебные пути вроде node_modules / src / dist
      if (/(^|\/)(node_modules|\.git|\.github)\//i.test(filePath)) return;
      seenIndex.add(filePath);
      indexJsonFiles.push({
        path: filePath,
        rawUrl: buildRawGitHubUrl(input.owner, input.repo, input.defaultBranch, filePath),
        blobUrl: buildBlobUrl(input.owner, input.repo, input.defaultBranch, filePath),
      });
    }
  };

  let treeOk = false;
  try {
    const treeUrl = `https://api.github.com/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/trees/${encodeURIComponent(input.defaultBranch)}?recursive=1`;
    const res = await publicGitHubGetJson<RawGitTreeResponse>(treeUrl);
    rateLimit = res.rateLimit;
    treeTruncated = Boolean(res.data.truncated);
    for (const node of res.data.tree ?? []) {
      if (node.type === 'blob' && node.path) {
        pushFile(node.path, typeof node.size === 'number' ? node.size : null);
      }
    }
    treeOk = true;
  } catch (err) {
    if (err instanceof GitHubRateLimitError) throw err;
    treeOk = false;
  }

  // Fallback на GET /contents/ при ошибке или усечённом дереве
  if (!treeOk || treeTruncated) {
    usedContentsFallback = true;
    const rootUrl = `https://api.github.com/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/contents/`;
    const res = await publicGitHubGetJson<RawContentItem[]>(rootUrl);
    rateLimit = res.rateLimit;
    if (Array.isArray(res.data)) {
      for (const item of res.data) {
        if (item.type === 'file') {
          pushFile(item.path, typeof item.size === 'number' ? item.size : null);
        }
      }
    }
  }

  // Опционально проверяем последний релиз (не ломаем результат при 404)
  const releaseAssets: RepoReleaseAsset[] = [];
  if (rateLimit.remaining === null || rateLimit.remaining > 2) {
    try {
      const relUrl = `https://api.github.com/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/releases/latest`;
      const relRes = await publicGitHubGetJson<RawReleaseResponse>(relUrl);
      rateLimit = relRes.rateLimit;
      for (const asset of relRes.data.assets ?? []) {
        if (asset.name.toLowerCase().endsWith('.apkg') && asset.browser_download_url) {
          releaseAssets.push({
            name: asset.name,
            size: asset.size ?? 0,
            downloadUrl: asset.browser_download_url,
            releaseTag: relRes.data.tag_name ?? 'latest',
            releaseUrl:
              relRes.data.html_url ??
              `https://github.com/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/releases/latest`,
          });
        }
      }
    } catch {
      // Нет релиза (404) или CORS/временная ошибка — просто пропускаем
    }
  }

  apkgFiles.sort((a, b) => a.path.localeCompare(b.path));
  indexJsonFiles.sort((a, b) => a.path.localeCompare(b.path));

  const result: RepoInspectionResult = {
    apkgFiles,
    indexJsonFiles,
    releaseAssets,
    usedContentsFallback,
    treeTruncated,
    fromCache: false,
    rateLimit,
  };
  await setExternalCache(cacheKey, result, EXTERNAL_CACHE_TTL_MS);
  return result;
}

export interface ApkgDownloadProgress {
  loadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

export type ApkgDownloadOutcome =
  | {
      kind: 'ok';
      file: File;
      resolvedUrl: string;
      transformed: boolean;
      sourceHint?: string;
    }
  | {
      kind: 'confirm_large';
      sizeBytes: number;
      resolvedUrl: string;
    }
  | {
      kind: 'lfs_pointer';
      resolvedUrl: string;
      fallbackOpenUrl: string;
    }
  | {
      kind: 'cancelled';
    }
  | {
      kind: 'error';
      code: 'invalid_url' | 'insecure_http' | 'cors_or_network' | 'http_status' | 'not_apkg';
      message: string;
      fallbackOpenUrl?: string;
    };

/**
 * Потоковое скачивание `.apkg` по HTTPS-ссылке БЕЗ заголовка Authorization.
 * Проверяет Git LFS-указатели, ZIP-сигнатуру PK и размер (>100 МБ).
 */
export async function downloadApkgFromUrl(input: {
  url: string;
  preferredFilename?: string;
  allowLarge?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ApkgDownloadProgress) => void;
}): Promise<ApkgDownloadOutcome> {
  const check = validateApkgDownloadUrl(input.url);
  if (!check.ok) {
    return {
      kind: 'error',
      code: check.isInsecureHttp ? 'insecure_http' : 'invalid_url',
      message: check.error,
    };
  }

  let resp: Response;
  try {
    resp = await fetch(check.url, {
      method: 'GET',
      credentials: 'omit',
      signal: input.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { kind: 'cancelled' };
    }
    return {
      kind: 'error',
      code: 'cors_or_network',
      message:
        'Сайт не разрешил прямое скачивание из браузера (ограничение CORS или ошибка сети). Откройте ссылку для ручного скачивания и затем выберите файл .apkg.',
      fallbackOpenUrl: check.originalUrl,
    };
  }

  if (!resp.ok) {
    const statusMsg =
      resp.status === 404
        ? 'Файл не найден по этой ссылке (404). Проверьте путь или ветку репозитория.'
        : resp.status === 403
          ? 'Доступ к файлу запрещён или заблокирован сервером (403). Попробуйте скачать файл вручную.'
          : `Сервер вернул ошибку (${resp.status}). Попробуйте скачать файл вручную.`;
    return {
      kind: 'error',
      code: 'http_status',
      message: statusMsg,
      fallbackOpenUrl: check.originalUrl,
    };
  }

  const lenHeader = resp.headers.get('content-length');
  const totalBytes = lenHeader ? Number.parseInt(lenHeader, 10) : null;
  const validTotalBytes =
    totalBytes !== null && Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : null;

  if (!input.allowLarge && validTotalBytes !== null && validTotalBytes > LARGE_APKG_WARNING_BYTES) {
    try {
      await resp.body?.cancel();
    } catch {
      // ignore cancel error
    }
    return {
      kind: 'confirm_large',
      sizeBytes: validTotalBytes,
      resolvedUrl: check.url,
    };
  }

  let bytes: Uint8Array;
  try {
    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      const chunks: Uint8Array[] = [];
      let loadedBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loadedBytes += value.byteLength;
          input.onProgress?.({
            loadedBytes,
            totalBytes: validTotalBytes,
            percent: validTotalBytes
              ? Math.min(100, Math.round((loadedBytes / validTotalBytes) * 100))
              : null,
          });
        }
      }

      bytes = new Uint8Array(loadedBytes);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else {
      const buf = await resp.arrayBuffer();
      bytes = new Uint8Array(buf);
      input.onProgress?.({
        loadedBytes: bytes.byteLength,
        totalBytes: bytes.byteLength,
        percent: 100,
      });
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { kind: 'cancelled' };
    }
    return {
      kind: 'error',
      code: 'cors_or_network',
      message:
        'Загрузка прервалась из-за ошибки сети или ограничения браузера. Скачайте файл вручную и выберите его с устройства.',
      fallbackOpenUrl: check.originalUrl,
    };
  }

  if (isGitLfsPointer(bytes)) {
    return {
      kind: 'lfs_pointer',
      resolvedUrl: check.url,
      fallbackOpenUrl: check.originalUrl,
    };
  }

  if (!hasZipSignature(bytes)) {
    return {
      kind: 'error',
      code: 'not_apkg',
      message:
        'Скачанный файл не похож на архив .apkg (отсутствует ZIP-сигнатура PK). Возможно, ссылка ведёт на HTML-страницу, а не на сам файл.',
      fallbackOpenUrl: check.originalUrl,
    };
  }

  const filename = input.preferredFilename || extractApkgFilenameFromUrl(check.url);
  const blobPart = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const file = new File([blobPart], filename, { type: 'application/zip' });

  return {
    kind: 'ok',
    file,
    resolvedUrl: check.url,
    transformed: check.transformed,
    sourceHint: check.sourceHint,
  };
}
