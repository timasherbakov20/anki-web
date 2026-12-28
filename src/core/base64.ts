/**
 * UTF-8-безопасное и стекобезопасное кодирование/декодирование Base64.
 * Работает одинаково в браузере, Web Worker и Node.js без spread-оператора и голого btoa(str).
 */

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Кодирует произвольный Uint8Array в Base64 чанками без риска Maximum call stack size exceeded.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';

  const parts: string[] = [];
  const CHUNK_BYTES = 24_576; // кратно 3 (8192 групп по 3 байта)

  for (let start = 0; start < len; start += CHUNK_BYTES) {
    const end = Math.min(start + CHUNK_BYTES, len);
    let out = '';
    let i = start;
    for (; i + 2 < end; i += 3) {
      const triple = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out +=
        B64_CHARS[(triple >>> 18) & 63] +
        B64_CHARS[(triple >>> 12) & 63] +
        B64_CHARS[(triple >>> 6) & 63] +
        B64_CHARS[triple & 63];
    }

    const remaining = end - i;
    if (remaining === 1) {
      const a = bytes[i];
      out += B64_CHARS[(a >>> 2) & 63] + B64_CHARS[(a << 4) & 63] + '==';
    } else if (remaining === 2) {
      const a = bytes[i];
      const b = bytes[i + 1];
      out +=
        B64_CHARS[(a >>> 2) & 63] +
        B64_CHARS[((a << 4) | (b >>> 4)) & 63] +
        B64_CHARS[(b << 2) & 63] +
        '=';
    }

    parts.push(out);
  }

  return parts.join('');
}

/**
 * Кодирует строку UTF-8 (включая кириллицу и эмодзи) в Base64.
 */
export function utf8ToBase64(text: string): string {
  return bytesToBase64(textEncoder.encode(text));
}

/**
 * Декодирует Base64-строку (с возможными переносами строк/пробелами) в Uint8Array без стековых ограничений.
 */
export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/[\s\r\n]+/g, '');
  const len = clean.length;
  if (len === 0) return new Uint8Array(0);

  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;

  const outLen = Math.max(0, Math.floor((len * 3) / 4) - pad);
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < len; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);

    const v0 = c0 < 128 ? B64_LOOKUP[c0] : -1;
    const v1 = c1 < 128 ? B64_LOOKUP[c1] : -1;
    const v2 = c2 < 128 ? B64_LOOKUP[c2] : -1;
    const v3 = c3 < 128 ? B64_LOOKUP[c3] : -1;

    if (v0 < 0 || v1 < 0) continue;

    if (outIdx < outLen) {
      out[outIdx++] = (v0 << 2) | (v1 >>> 4);
    }
    if (v2 >= 0 && outIdx < outLen) {
      out[outIdx++] = ((v1 & 0x0f) << 4) | (v2 >>> 2);
    }
    if (v3 >= 0 && outIdx < outLen) {
      out[outIdx++] = ((v2 & 0x03) << 6) | v3;
    }
  }

  return outIdx === outLen ? out : out.subarray(0, outIdx);
}

/**
 * Декодирует Base64 в UTF-8 строку (корректно для кириллицы и эмодзи).
 */
export function base64ToUtf8(base64: string): string {
  return textDecoder.decode(base64ToBytes(base64));
}

/**
 * Снимает возможный UTF-8 BOM (\uFEFF) с начала текста.
 */
export function stripUtf8Bom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
