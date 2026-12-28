import {
  DEFAULT_LIBRARY_URL,
  parseLibraryCatalog,
  parseLibraryDeckDocument,
  resolveLibraryRelativeUrl,
  validateLibraryUrl,
  type LibraryCatalog,
  type LibraryDeckDocument,
  type LibraryMediaEntry,
  type MediaIndexEntry,
} from '../core';
import { hasMediaBlob, saveMediaWithQueue } from '../storage';

export interface LoadedLibraryCatalog {
  url: string;
  catalog: LibraryCatalog;
}

/**
 * Загружает публичный каталог `index.json` строго БЕЗ Authorization/PAT-заголовков.
 */
export async function fetchLibraryCatalog(catalogUrl: string): Promise<LibraryCatalog> {
  const check = validateLibraryUrl(catalogUrl);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const resp = await fetch(check.url, {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-cache',
    headers: {
      Accept: 'application/json',
    },
  });
  if (!resp.ok) {
    throw new Error(`Не удалось загрузить каталог (${resp.status}).`);
  }
  const json: unknown = await resp.json();
  return parseLibraryCatalog(json);
}

/**
 * Загружает встроенный каталог и все пользовательские публичные URL.
 */
export async function fetchAllLibraryCatalogs(
  customUrls: string[] = [],
): Promise<{ loaded: LoadedLibraryCatalog[]; errors: Array<{ url: string; message: string }> }> {
  const urls = Array.from(new Set([DEFAULT_LIBRARY_URL, ...customUrls.map((u) => u.trim()).filter(Boolean)]));
  const loaded: LoadedLibraryCatalog[] = [];
  const errors: Array<{ url: string; message: string }> = [];

  await Promise.all(
    urls.map(async (url) => {
      try {
        const catalog = await fetchLibraryCatalog(url);
        loaded.push({ url, catalog });
      } catch (err) {
        errors.push({
          url,
          message: err instanceof Error ? err.message : 'Ошибка загрузки каталога.',
        });
      }
    }),
  );

  // Встроенный каталог всегда первый
  loaded.sort((a, b) =>
    a.url === DEFAULT_LIBRARY_URL ? -1 : b.url === DEFAULT_LIBRARY_URL ? 1 : a.catalog.title.localeCompare(b.catalog.title),
  );

  return { loaded, errors };
}

/**
 * Загружает JSON-файл колоды из публичной библиотеки (без PAT).
 */
export async function fetchLibraryDeck(
  catalogUrl: string,
  deckUrl: string,
): Promise<LibraryDeckDocument> {
  const check = validateLibraryUrl(deckUrl);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const resolved = resolveLibraryRelativeUrl(catalogUrl, check.url);
  const resp = await fetch(resolved, {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-cache',
    headers: {
      Accept: 'application/json',
    },
  });
  if (!resp.ok) {
    throw new Error(`Не удалось загрузить колоду (${resp.status}).`);
  }
  const json: unknown = await resp.json();
  return parseLibraryDeckDocument(json);
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Загружает опциональные медиафайлы из публичной колоды в локальный IndexedDB.
 * При подключённой синхронизации GitHub файлы также попадают в `media_queue`.
 */
export async function downloadLibraryMedia(
  catalogUrl: string,
  deckUrl: string,
  mediaItems: LibraryMediaEntry[],
  enqueueUpload: boolean,
  onProgress?: (done: number, total: number) => void,
): Promise<{ entries: MediaIndexEntry[]; downloaded: number; failed: number }> {
  const entries: MediaIndexEntry[] = [];
  let downloaded = 0;
  let failed = 0;
  const resolvedDeckUrl = resolveLibraryRelativeUrl(catalogUrl, deckUrl);

  for (let i = 0; i < mediaItems.length; i++) {
    const item = mediaItems[i];
    onProgress?.(i, mediaItems.length);
    try {
      const alreadyExists = await hasMediaBlob(item.sha256);
      const ext = item.ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
      const path = `media/${item.sha256.slice(0, 2)}/${item.sha256}.${ext}`;
      const indexEntry: MediaIndexEntry = {
        sha256: item.sha256,
        path,
        ext,
        mimeType: item.mimeType,
        size: item.size,
        originalNames: item.originalName ? [item.originalName] : [`${item.sha256}.${ext}`],
        createdAt: Date.now(),
      };

      if (!alreadyExists) {
        const mediaUrl = resolveLibraryRelativeUrl(resolvedDeckUrl, item.url);
        const resp = await fetch(mediaUrl, { method: 'GET', credentials: 'omit' });
        if (!resp.ok) {
          failed++;
          continue;
        }
        const buf = await resp.arrayBuffer();
        const actualSha = await computeSha256Hex(buf);
        if (actualSha.toLowerCase() !== item.sha256.toLowerCase()) {
          failed++;
          continue;
        }
        indexEntry.size = buf.byteLength;
        const blob = new Blob([buf], { type: item.mimeType });
        await saveMediaWithQueue(indexEntry, blob, enqueueUpload);
        downloaded++;
      }

      entries.push(indexEntry);
    } catch {
      failed++;
    }
  }
  onProgress?.(mediaItems.length, mediaItems.length);
  return { entries, downloaded, failed };
}
