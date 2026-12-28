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

export function safeDecodeFilename(name: string): string {
  const trimmed = name.trim();
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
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
    const raw = match[1].trim();
    if (raw && !isContentAddressedRef(raw) && !seen.has(raw)) {
      seen.add(raw);
      out.push(raw);
    }
  }
  return out;
}

/**
 * Извлекает локальные имена файлов из `<img src="...">`, игнорируя http(s) и data URL.
 */
export function extractImgSrcTokens(html: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const regex = new RegExp(IMG_SRC_REGEX.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const src = (match[2] ?? match[3] ?? match[4] ?? '').trim();
    if (!src) continue;
    if (/^(https?:|data:|blob:)/i.test(src)) continue;
    const decoded = safeDecodeFilename(src);
    if (!seen.has(decoded)) {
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
 * Переписывает `[sound:имя]` -> `[sound:sha256:<hex>]` и `<img src="имя">` -> `<img data-media-sha256="<hex>" alt="">`.
 */
export function rewriteMediaTokens(
  text: string,
  nameToSha256: Map<string, string>,
): string {
  const lookup = (name: string): string | undefined => {
    const trimmed = name.trim();
    return (
      nameToSha256.get(trimmed) ??
      nameToSha256.get(safeDecodeFilename(trimmed)) ??
      nameToSha256.get(trimmed.toLowerCase()) ??
      nameToSha256.get(safeDecodeFilename(trimmed).toLowerCase())
    );
  };

  let out = text.replace(SOUND_TOKEN_REGEX, (full, rawName: string) => {
    const trimmed = rawName.trim();
    if (isContentAddressedRef(trimmed)) return full;
    const sha = lookup(trimmed);
    return sha ? `[sound:sha256:${sha}]` : full;
  });

  out = out.replace(
    IMG_SRC_REGEX,
    (full, _before: string, dq?: string, sq?: string, uq?: string) => {
      const src = (dq ?? sq ?? uq ?? '').trim();
      if (!src || /^(https?:|data:|blob:)/i.test(src)) return full;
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

  // Удаляем <script>, <style>, <iframe>, <object>, <embed>
  out = out.replace(/<\s*(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  out = out.replace(/<\s*(script|style|iframe|object|embed)\b[^>]*\/?>/gi, '');

  // Удаляем inline on* обработчики событий
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Удаляем javascript: ссылки
  out = out.replace(/\b(href|src)\s*=\s*(["'])\s*javascript:[\s\S]*?\2/gi, '');

  // Удаляем теги <font color="..."> сохраняя содержимое
  out = out.replace(/<\s*font\b[^>]*>/gi, '<span>');
  out = out.replace(/<\s*\/\s*font\s*>/gi, '</span>');

  // Удаляем inline style целиком (в частности color/background/background-color) и bgcolor
  out = out.replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s+bgcolor\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s+color\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Нормализуем Anki line-breaks &nbsp; только при необходимости
  return out.trim();
}
