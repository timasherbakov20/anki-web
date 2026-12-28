export const GIT_LFS_SIGNATURE = 'version https://git-lfs.github.com/spec/v1';
export const LARGE_APKG_WARNING_BYTES = 100 * 1024 * 1024; // 100 МБ

export type ApkgUrlValidationResult =
  | {
      ok: true;
      url: string;
      originalUrl: string;
      transformed: boolean;
      sourceHint?: string;
    }
  | {
      ok: false;
      error: string;
      isInsecureHttp?: boolean;
    };

/**
 * Кодирует каждый сегмент пути для raw.githubusercontent.com без экранирования `/`.
 */
export function encodeGitHubPath(rawPath: string): string {
  return rawPath
    .split('/')
    .filter((seg) => seg.length > 0)
    .map((seg) => {
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch {
        return encodeURIComponent(seg);
      }
    })
    .join('/');
}

/**
 * Автоматически преобразует обычные ссылки GitHub (`blob`, `raw`, `raw.github.com`)
 * в прямые ссылки `https://raw.githubusercontent.com/...`.
 */
export function normalizeGitHubApkgUrl(rawUrl: string): {
  url: string;
  transformed: boolean;
  sourceHint?: string;
} {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { url: trimmed, transformed: false };
  }

  const host = parsed.hostname.toLowerCase();

  // https://raw.github.com/{owner}/{repo}/{branch}/{path}
  if (host === 'raw.github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 4) {
      const [owner, repo, branch, ...rest] = parts;
      return {
        url: `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodeGitHubPath(rest.join('/'))}${parsed.search}`,
        transformed: true,
        sourceHint: 'raw.github.com → raw.githubusercontent.com',
      };
    }
  }

  // https://github.com/{owner}/{repo}/blob/{branch}/{path}
  // https://github.com/{owner}/{repo}/raw/{branch}/{path}
  if (host === 'github.com' || host === 'www.github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 5 && (parts[2] === 'blob' || parts[2] === 'raw')) {
      const [owner, repo, mode, branch, ...rest] = parts;
      // Для ветки с именем без слэша (стандартный случай GitHub blob URL)
      return {
        url: `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodeGitHubPath(rest.join('/'))}${parsed.search}`,
        transformed: true,
        sourceHint: `github.com/${mode} → raw.githubusercontent.com`,
      };
    }
  }

  return { url: parsed.toString(), transformed: false };
}

/**
 * Строгая валидация URL для прямого скачивания `.apkg` в браузере.
 * Разрешает только `https://`; для `http://` возвращает понятную подсказку о mixed content.
 */
export function validateApkgDownloadUrl(raw: string): ApkgUrlValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Вставьте прямую HTTPS-ссылку на файл .apkg.' };
  }
  if (/[\s<>]/.test(trimmed)) {
    return { ok: false, error: 'Ссылка не должна содержать пробелы или недопустимые символы.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Некорректный адрес. Используйте полную ссылку, начинающуюся с https://',
    };
  }

  if (parsed.protocol === 'http:') {
    return {
      ok: false,
      isInsecureHttp: true,
      error:
        'Браузер блокирует скачивание по небезопасному http:// со страницы https:// (mixed content). Замените http:// на https:// или скачайте файл вручную.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Разрешены только ссылки с протоколом https:// (javascript:, file:, data: запрещены).',
    };
  }

  const normalized = normalizeGitHubApkgUrl(parsed.toString());
  return {
    ok: true,
    url: normalized.url,
    originalUrl: parsed.toString(),
    transformed: normalized.transformed,
    sourceHint: normalized.sourceHint,
  };
}

/**
 * Распознаёт Git LFS-указатель вместо настоящего бинарного `.apkg`.
 */
export function isGitLfsPointer(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > 1024) return false;
  const headerSlice = bytes.subarray(0, Math.min(bytes.byteLength, 64));
  const text = new TextDecoder('utf-8', { fatal: false }).decode(headerSlice);
  return text.startsWith(GIT_LFS_SIGNATURE);
}

/**
 * Базовая проверка ZIP-сигнатуры (`PK\x03\x04`, `PK\x05\x06`, `PK\x07\x08`),
 * которой обязан начинаться любой `.apkg`-архив.
 */
export function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  );
}

/**
 * Извлекает безопасное имя файла `.apkg` из URL.
 */
export function extractApkgFilenameFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const lastSeg = parsed.pathname.split('/').filter(Boolean).pop() ?? 'deck.apkg';
    let decoded = lastSeg;
    try {
      decoded = decodeURIComponent(lastSeg);
    } catch {
      // keep raw segment
    }
    const clean = decoded.replace(/[\\/:*?"<>|]/g, '_').trim();
    if (!clean) return 'deck.apkg';
    return clean.toLowerCase().endsWith('.apkg') ? clean : `${clean}.apkg`;
  } catch {
    return 'deck.apkg';
  }
}

/**
 * Формирует безопасный URL поиска на AnkiWeb.
 */
export function buildAnkiWebSearchUrl(query: string): string {
  const q = query.trim();
  if (!q) return 'https://ankiweb.net/shared/decks';
  return `https://ankiweb.net/shared/decks?search=${encodeURIComponent(q)}`;
}

/**
 * Форматирует оставшееся время до сброса лимита GitHub API на русском.
 */
export function formatRateLimitCountdown(resetAtMs: number, nowMs = Date.now()): string {
  const remainingSec = Math.max(0, Math.ceil((resetAtMs - nowMs) / 1000));
  if (remainingSec <= 0) return 'сейчас';
  if (remainingSec < 60) return `через ${remainingSec} сек`;
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  if (mins >= 60) {
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins > 0 ? `через ${hours} ч ${remMins} мин` : `через ${hours} ч`;
  }
  return secs > 0 ? `через ${mins} мин ${secs} сек` : `через ${mins} мин`;
}

export function buildRawGitHubUrl(
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
): string {
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodeGitHubPath(filePath)}`;
}

export function formatFileSizeShort(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}
