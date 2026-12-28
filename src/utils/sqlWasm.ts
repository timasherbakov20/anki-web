import sqlWasmAssetUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { isValidWasmMagic } from '../core';
import { recordDiagnosticError } from '../services/diagnostics';

let cachedWasmBytes: ArrayBuffer | null = null;

async function tryFetchWasm(url: string): Promise<{
  bytes?: ArrayBuffer;
  status: number;
  contentType: string;
  magicHex: string;
  url: string;
  error?: string;
}> {
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    const contentType = response.headers.get('Content-Type') || 'не указан';
    if (!response.ok) {
      return {
        url,
        status: response.status,
        contentType,
        magicHex: '',
        error: `HTTP ${response.status} (${contentType})`,
      };
    }

    const buf = await response.arrayBuffer();
    const head = new Uint8Array(buf.slice(0, 4));
    const magicHex = Array.from(head)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(' ');

    if (!isValidWasmMagic(head)) {
      const hint = contentType.toLowerCase().includes('html')
        ? ' вместо .wasm пришла HTML-страница'
        : ' неверная сигнатура WebAssembly';
      return {
        url,
        status: response.status,
        contentType,
        magicHex,
        error: `ожидалось 00 61 73 6d, получено ${magicHex || 'пусто'}${hint}`,
      };
    }

    return {
      url,
      status: response.status,
      contentType,
      magicHex,
      bytes: buf,
    };
  } catch (err) {
    return {
      url,
      status: 0,
      contentType: 'сетевая ошибка',
      magicHex: '',
      error: err instanceof Error ? err.message : 'Сбой сети при загрузке .wasm',
    };
  }
}

/**
 * Загружает `sql-wasm.wasm` в основном потоке по абсолютному URL относительно `document.baseURI`
 * (работает одновременно в AI Studio dev-режиме и на GitHub Pages с `base: './'`).
 * Проверяет магические байты `00 61 73 6d` перед передачей в Web Worker.
 * Возвращает свежую копию ArrayBuffer для безопасной передачи через Transferable.
 */
export async function loadSqlWasmBinary(): Promise<ArrayBuffer> {
  if (cachedWasmBytes) {
    return cachedWasmBytes.slice(0);
  }

  const baseHref = typeof document !== 'undefined' ? document.baseURI : window.location.href;
  const candidates: string[] = [];

  try {
    candidates.push(new URL(sqlWasmAssetUrl, baseHref).href);
  } catch {
    candidates.push(sqlWasmAssetUrl);
  }

  const fallbackUrl = new URL('./sql-wasm.wasm', baseHref).href;
  if (!candidates.includes(fallbackUrl)) {
    candidates.push(fallbackUrl);
  }

  let lastFailure: Awaited<ReturnType<typeof tryFetchWasm>> | null = null;
  for (const url of candidates) {
    const attempt = await tryFetchWasm(url);
    if (attempt.bytes) {
      cachedWasmBytes = attempt.bytes;
      return attempt.bytes.slice(0);
    }
    lastFailure = attempt;
    void recordDiagnosticError({
      stage: 'wasm',
      message: `Не удалось загрузить sql-wasm.wasm: ${attempt.error ?? 'неизвестная ошибка'}`,
      status: attempt.status || undefined,
      url: attempt.url,
    });
  }

  const message = lastFailure
    ? `Не удалось загрузить движок SQLite (sql-wasm.wasm). URL: ${lastFailure.url} · HTTP: ${lastFailure.status || 'ошибка сети'} · Content-Type: ${lastFailure.contentType} · Причина: ${lastFailure.error ?? 'неизвестно'}.`
    : 'Не удалось загрузить движок SQLite (sql-wasm.wasm).';

  throw new Error(message);
}
