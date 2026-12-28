/**
 * Чистые утилиты контент-адресации медиафайлов и очистки HTML из .apkg.
 * Не зависят от React, DOM, IndexedDB или fetch.
 */

const SOUND_TOKEN_REGEX = /\[sound:([^\]]+)\]/g;
const IMG_SRC_REGEX = /<img\b([^>]*?)\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>/gi;

export const SUPPORTED_AUDIO_EXTENSIONS = new Set(['mp3', 'ogg', 'm4a', 'wav', 'flac', 'aac']);
export const SUPPORTED_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

const EXT_TO_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

export function getFileExtension(filename: string): string {
  const clean = filename.split('?')[0].split('#')[0].trim();
  const idx = clean.lastIndexOf('.');
  if (idx === -1 || idx === clean.length - 1) return '';
  return clean.slice(idx + 1).toLowerCase();
}

export function normalizeMediaExt(filename: string): string {
  const ext = getFileExtension(filename);
  if (ext === 'jpeg') return 'jpg';
  return ext;
}

export function isSupportedMediaFilename(filename: string): boolean {
  const ext = getFileExtension(filename);
  return SUPPORTED_AUDIO_EXTENSIONS.has(ext) || SUPPORTED_IMAGE_EXTENSIONS.has(ext);
}

export function isAudioExtension(ext: string): boolean {
  return SUPPORTED_AUDIO_EXTENSIONS.has(ext.toLowerCase());
}

export function detectMediaMime(filenameOrExt: string): { ext: string; mimeType: string } {
  const raw = filenameOrExt.includes('.') ? getFileExtension(filenameOrExt) : filenameOrExt.toLowerCase();
  const ext = raw === 'jpeg' ? 'jpg' : raw || 'bin';
  const mimeType = EXT_TO_MIME[raw] ?? EXT_TO_MIME[ext] ?? 'application/octet-stream';
  return { ext, mimeType };
}

export function buildMediaRepoPath(sha256: string, ext: string): string {
  const cleanSha = sha256.toLowerCase().trim();
  const cleanExt = ext.toLowerCase().replace(/^\./, '') || 'bin';
  return `media/${cleanSha.slice(0, 2)}/${cleanSha}.${cleanExt}`;
}

export function isContentAddressedRef(ref: string): boolean {
  return /^sha256:[a-f0-9]{64}$/i.test(ref.trim());
}

export function parseContentAddressedSha(ref: string): string | null {
  const match = /^sha256:([a-f0-9]{64})$/i.exec(ref.trim());
  return match ? match[1].toLowerCase() : null;
}

export const MAX_MEDIA_ORIGINAL_NAMES = 5;
const MAX_SINGLE_ALIAS_LENGTH = 120;

export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;|&#x0*27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : _m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : _m;
    });
}

export function safeDecodeFilename(name: string): string {
  const unescaped = decodeHtmlEntities(name).trim();
  try {
    return decodeURIComponent(unescaped);
  } catch {
    return unescaped;
  }
}

/**
 * Генерирует нормализованные ключи поиска медиафайла:
 * оригинал, HTML-unescaped, URL-decoded, NFC/NFD и lowercase.
 */
export function buildMediaLookupKeys(name: string): string[] {
  const set = new Set<string>();
  const add = (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) return;
    set.add(trimmed);
    set.add(trimmed.toLowerCase());
    try {
      const nfc = trimmed.normalize('NFC');
      set.add(nfc);
      set.add(nfc.toLowerCase());
      const nfd = trimmed.normalize('NFD');
      set.add(nfd);
      set.add(nfd.toLowerCase());
    } catch {
      // ignore normalize errors
    }
  };

  add(name);
  const htmlDecoded = decodeHtmlEntities(name);
  add(htmlDecoded);
  add(safeDecodeFilename(name));
  add(safeDecodeFilename(htmlDecoded));
  return Array.from(set);
}

/**
 * Ограничивает число сохраняемых алиасов имён на один SHA-256, чтобы meta.json не раздувался.
 */
export function mergeMediaOriginalNames(
  existing: string[] | undefined,
  incoming: string[] | undefined,
  limit = MAX_MEDIA_ORIGINAL_NAMES,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of [...(existing ?? []), ...(incoming ?? [])]) {
    const clean = String(raw ?? '').trim().slice(0, MAX_SINGLE_ALIAS_LENGTH);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= limit) break;
  }

  return result;
}

/**
 * Извлекает уникальные имена файлов из токенов [sound:filename.mp3].
 */
export function extractSoundTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const regex = new RegExp(SOUND_TOKEN_REGEX.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = decodeHtmlEntities(match[1]).trim();
    if (raw && !isContentAddressedRef(raw) && !seen.has(raw)) {
      seen.add(raw);
      out.push(raw);
    }
  }
  return out;
}

/**
 * Извлекает локальные имена файлов из `<img src="...">`, игнорируя http(s), blob и data URL.
 */
export function extractImgSrcTokens(html: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const regex = new RegExp(IMG_SRC_REGEX.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const rawSrc = (match[2] ?? match[3] ?? match[4] ?? '').trim();
    if (!rawSrc) continue;
    const src = decodeHtmlEntities(rawSrc).trim();
    if (/^(https?:|data:|blob:)/i.test(src)) continue;
    const decoded = safeDecodeFilename(src);
    if (decoded && !seen.has(decoded)) {
      seen.add(decoded);
      out.push(decoded);
    }
  }
  return out;
}

export function extractAllMediaTokens(text: string): string[] {
  const seen = new Set<string>();
  for (const s of extractSoundTokens(text)) seen.add(s);
  for (const img of extractImgSrcTokens(text)) seen.add(img);
  return Array.from(seen);
}

/**
 * Переписывает `[sound:имя]` -> `[sound:sha256:<hex>]` и `<img src="имя">` -> `<img data-media-sha256="<hex>" alt="" loading="lazy">`.
 */
export function rewriteMediaTokens(
  text: string,
  nameToSha256: Map<string, string>,
): string {
  const lookup = (name: string): string | undefined => {
    for (const key of buildMediaLookupKeys(name)) {
      const found = nameToSha256.get(key);
      if (found) return found;
    }
    return undefined;
  };

  let out = text.replace(SOUND_TOKEN_REGEX, (full, rawName: string) => {
    const trimmed = decodeHtmlEntities(rawName).trim();
    if (isContentAddressedRef(trimmed)) return full;
    const sha = lookup(trimmed);
    return sha ? `[sound:sha256:${sha}]` : full;
  });

  out = out.replace(
    IMG_SRC_REGEX,
    (full, _before: string, dq?: string, sq?: string, uq?: string) => {
      const rawSrc = (dq ?? sq ?? uq ?? '').trim();
      if (!rawSrc) return '';
      const src = decodeHtmlEntities(rawSrc).trim();
      if (/^(https?:|data:image\/|blob:)/i.test(src)) return full;
      if (/^(javascript:|vbscript:|data:)/i.test(src)) return '';
      const sha = lookup(src);
      if (!sha) return '';
      return `<img data-media-sha256="${sha}" alt="" loading="lazy">`;
    },
  );

  return out;
}

/**
 * Убирает опасные теги, inline-обработчики событий и жёсткие цвета/фоны из HTML Anki,
 * которые ломают тёмную тему. На слое отображения дополнительно применяется DOMPurify.
 */
export function sanitizeApkgHtmlForDarkMode(rawHtml: string): string {
  if (!rawHtml) return '';
  let out = rawHtml;

  // Удаляем <script>, <style>, <iframe>, <object>, <embed>, <form>, <link>, <meta>
  out = out.replace(
    /<\s*(script|style|iframe|object|embed|form|svg)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    '',
  );
  out = out.replace(
    /<\s*(script|style|iframe|object|embed|form|link|meta|base)\b[^>]*\/?>/gi,
    '',
  );

  // Удаляем inline on* обработчики событий
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Удаляем опасные URI-схемы (javascript:, vbscript:, data:text/html)
  out = out.replace(
    /\s+(href|src|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*'|(?:\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^\s>]*))/gi,
    '',
  );

  // Удаляем теги <font color="..."> сохраняя содержимое
  out = out.replace(/<\s*font\b[^>]*>/gi, '<span>');
  out = out.replace(/<\s*\/\s*font\s*>/gi, '</span>');

  // Удаляем inline style целиком (в частности color/background/background-color) и bgcolor/color
  out = out.replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s+bgcolor\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s+color\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  return out.trim();
}
