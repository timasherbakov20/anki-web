/// <reference lib="webworker" />
import { AsyncUnzipInflate, Unzip, type UnzipFile } from 'fflate';
import { decompress as fzstdDecompress } from 'fzstd';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import {
  buildDecksFromAnki,
  buildMediaLookupKeys,
  buildMediaRepoPath,
  chooseCollectionEntry,
  collectNoteMediaNames,
  convertAnkiNotetype,
  convertNotesBatch,
  detectMediaMime,
  hasZstdMagic,
  isSupportedMediaFilename,
  isValidWasmMagic,
  mergeMediaOriginalNames,
  parseAnkiMediaProtobuf,
  parseAnkiNotetypeKindProtobuf,
  parseAnkiTemplateConfigProtobuf,
  stripUtf8Bom,
  type ApkgAnalyzeResult,
  type ApkgCollectionFormat,
  type ApkgDeckPreview,
  type ApkgWorkerRequest,
  type ApkgWorkerResponse,
  type MediaIndexEntry,
  type RawAnkiCard,
  type RawAnkiDeck,
  type RawAnkiNote,
  type RawAnkiNotetype,
} from '../core';

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: ApkgWorkerResponse, transfer: Transferable[] = []): void {
  ctx.postMessage(msg, transfer);
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function maybeDecompressZstd(bytes: Uint8Array): Uint8Array {
  return hasZstdMagic(bytes) ? fzstdDecompress(bytes) : bytes;
}

/**
 * Сканирует ZIP-архив без полной распаковки всех файлов в память.
 * Возвращает карту entries и их распаковщик по запросу.
 */
async function indexZipEntries(
  file: File,
  wantedNames: (name: string) => boolean,
): Promise<{
  allEntryNames: Set<string>;
  entrySizes: Map<string, number>;
  extracted: Map<string, Uint8Array>;
}> {
  const allEntryNames = new Set<string>();
  const entrySizes = new Map<string, number>();
  const pendingReads: Promise<void>[] = [];
  const extracted = new Map<string, Uint8Array>();

  const unzip = new Unzip();
  unzip.register(AsyncUnzipInflate);

  unzip.onfile = (entry: UnzipFile) => {
    allEntryNames.add(entry.name);
    if (typeof entry.originalSize === 'number') {
      entrySizes.set(entry.name, entry.originalSize);
    }
    if (!wantedNames(entry.name)) {
      return;
    }

    const p = new Promise<void>((resolve, reject) => {
      const chunks: Uint8Array[] = [];
      entry.ondata = (err, chunk, final) => {
        if (err) {
          reject(err);
          return;
        }
        if (chunk && chunk.byteLength > 0) {
          chunks.push(chunk);
        }
        if (final) {
          extracted.set(entry.name, concatChunks(chunks));
          chunks.length = 0;
          resolve();
        }
      };
      entry.start();
    });
    pendingReads.push(p);
  };

  // Читаем File по частям через stream() (экономит RAM на iOS Safari)
  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        unzip.push(new Uint8Array(0), true);
        break;
      }
      if (value) {
        unzip.push(value, false);
      }
    }
  } else {
    const buf = new Uint8Array(await file.arrayBuffer());
    unzip.push(buf, true);
  }

  await Promise.all(pendingReads);
  return { allEntryNames, entrySizes, extracted };
}

/**
 * Дочитывает конкретный набор записей из ZIP по именам (последовательно/партиями).
 */
async function extractZipSubset(
  file: File,
  targetNames: Set<string>,
  onEntry: (name: string, bytes: Uint8Array) => Promise<void>,
): Promise<void> {
  if (targetNames.size === 0) return;

  const unzip = new Unzip();
  unzip.register(AsyncUnzipInflate);
  const queue: Array<Promise<void>> = [];

  unzip.onfile = (entry: UnzipFile) => {
    if (!targetNames.has(entry.name)) return;
    const p = new Promise<void>((resolve, reject) => {
      const chunks: Uint8Array[] = [];
      entry.ondata = (err, chunk, final) => {
        if (err) {
          reject(err);
          return;
        }
        if (chunk && chunk.byteLength > 0) chunks.push(chunk);
        if (final) {
          const merged = concatChunks(chunks);
          chunks.length = 0;
          onEntry(entry.name, merged).then(resolve, reject);
        }
      };
      entry.start();
    });
    queue.push(p);
  };

  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        unzip.push(new Uint8Array(0), true);
        break;
      }
      if (value) {
        unzip.push(value, false);
      }
    }
  } else {
    const buf = new Uint8Array(await file.arrayBuffer());
    unzip.push(buf, true);
  }

  await Promise.all(queue);
}

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function getSqlJs(baseUrl: string, wasmBinary?: ArrayBuffer): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    if (wasmBinary) {
      const head = new Uint8Array(wasmBinary, 0, Math.min(4, wasmBinary.byteLength));
      if (!isValidWasmMagic(head)) {
        const hex = Array.from(head)
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(' ');
        return Promise.reject(
          new Error(
            `Передан некорректный файл sql-wasm.wasm (ожидалось 00 61 73 6d, получено ${hex || 'пусто'}).`,
          ),
        );
      }
      sqlJsPromise = initSqlJs({ wasmBinary }).catch((err) => {
        sqlJsPromise = null;
        throw err;
      });
    } else {
      const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
      const wasmUrl = new URL(`${normalizedBase}sql-wasm.wasm`, self.location.href).href;
      sqlJsPromise = initSqlJs({
        locateFile: () => wasmUrl,
      }).catch((err) => {
        sqlJsPromise = null;
        throw err;
      });
    }
  }
  return sqlJsPromise;
}

function tableExists(db: Database, name: string): boolean {
  const res = db.exec(
    `SELECT name FROM sqlite_master WHERE type='table' AND name='${name.replace(/'/g, "''")}'`,
  );
  return res.length > 0 && res[0].values.length > 0;
}

interface ParsedAnkiCollection {
  format: ApkgCollectionFormat;
  colCreationSec: number;
  decks: RawAnkiDeck[];
  notetypes: RawAnkiNotetype[];
  notes: RawAnkiNote[];
  cards: RawAnkiCard[];
  mediaMap: Map<string, string>; // zipKey -> originalName
  mediaSizesFromProto: Map<string, number>; // zipKey -> byte size
  warnings: string[];
}

function parseMediaTable(
  rawMediaBytes: Uint8Array | undefined,
  format: ApkgCollectionFormat,
): { mediaMap: Map<string, string>; mediaSizes: Map<string, number> } {
  const mediaMap = new Map<string, string>();
  const mediaSizes = new Map<string, number>();
  if (!rawMediaBytes || rawMediaBytes.byteLength === 0) {
    return { mediaMap, mediaSizes };
  }

  // Проверяем Zstandard для любого формата архива
  const data = maybeDecompressZstd(rawMediaBytes);

  // Снимаем возможный UTF-8 BOM (\uFEFF) перед проверкой JSON
  const decodedText = stripUtf8Bom(new TextDecoder('utf-8', { fatal: false }).decode(data)).trimStart();
  const startsWithBrace = decodedText.startsWith('{');
  if (format !== 'anki21b' || startsWithBrace) {
    try {
      const parsed = JSON.parse(decodedText) as Record<string, string>;
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string' && v.trim()) {
            mediaMap.set(k.trim(), v.trim());
          }
        }
        return { mediaMap, mediaSizes };
      }
    } catch {
      // Fallback к protobuf ниже
    }
  }

  // Современный protobuf для .anki21b
  try {
    const entries = parseAnkiMediaProtobuf(data);
    for (const entry of entries) {
      mediaMap.set(entry.zipKey, entry.name);
      if (entry.size > 0) mediaSizes.set(entry.zipKey, entry.size);
    }
  } catch {
    // Если media пустой или нестандартный — продолжаем без падения
  }

  return { mediaMap, mediaSizes };
}

function readAnkiCollectionFromDb(
  db: Database,
  format: ApkgCollectionFormat,
  mediaBytes: Uint8Array | undefined,
): ParsedAnkiCollection {
  const warnings: string[] = [];

  let colCreationSec = Math.floor(Date.now() / 1000);
  try {
    const crtRes = db.exec('SELECT crt FROM col LIMIT 1');
    if (crtRes.length > 0 && crtRes[0].values.length > 0) {
      const parsedCrt = Number(crtRes[0].values[0][0]);
      if (Number.isFinite(parsedCrt) && parsedCrt >= 631_152_000 && parsedCrt <= 7_258_118_400) {
        colCreationSec = parsedCrt;
      }
    }
  } catch {
    // оставляем текущий timestamp
  }

  // === Decks (схема 2.1.28+ с автоматическим fallback на JSON в col.decks) ===
  const decks: RawAnkiDeck[] = [];
  if (tableExists(db, 'decks')) {
    try {
      const res = db.exec('SELECT id, name FROM decks');
      if (res.length > 0) {
        for (const row of res[0].values) {
          const id = String(row[0]);
          // В anki21b символ \x1f используется как разделитель иерархии вместо ::
          const rawName = String(row[1] ?? '').replace(/\x1f/g, '::').trim();
          if (rawName) decks.push({ id, name: rawName });
        }
      }
    } catch {
      // fallback ниже
    }
  }
  if (decks.length === 0) {
    try {
      const colDecksRes = db.exec('SELECT decks FROM col LIMIT 1');
      const rawJson = colDecksRes.length > 0 ? colDecksRes[0].values[0]?.[0] : null;
      if (rawJson && typeof rawJson === 'string' && rawJson.trim()) {
        const decksJson = JSON.parse(stripUtf8Bom(rawJson)) as Record<
          string,
          { id?: number | string; name?: string }
        >;
        for (const [key, val] of Object.entries(decksJson ?? {})) {
          if (!val || typeof val !== 'object') continue;
          const id = String(val.id ?? key);
          const name = String(val.name ?? '').replace(/\x1f/g, '::').trim();
          if (name) decks.push({ id, name });
        }
      }
    } catch {
      warnings.push('Не удалось разобрать таблицу колод col.decks.');
    }
  }

  // === Notetypes / Models (схема 2.1.45+ с автоматическим fallback на JSON в col.models) ===
  const notetypes: RawAnkiNotetype[] = [];
  if (tableExists(db, 'notetypes') && tableExists(db, 'fields') && tableExists(db, 'templates')) {
    try {
      const ntRows = db.exec('SELECT id, name, config FROM notetypes');
      const fieldRows = db.exec('SELECT ntid, ord, name FROM fields ORDER BY ntid, ord');
      const tplRows = db.exec('SELECT ntid, ord, name, config FROM templates ORDER BY ntid, ord');

      const fieldsByNt = new Map<string, string[]>();
      if (fieldRows.length > 0) {
        for (const row of fieldRows[0].values) {
          const ntid = String(row[0]);
          const name = String(row[2] ?? '');
          const list = fieldsByNt.get(ntid) ?? [];
          list.push(name);
          fieldsByNt.set(ntid, list);
        }
      }

      const tplsByNt = new Map<
        string,
        Array<{ ordinal: number; name: string; front: string; back: string }>
      >();
      if (tplRows.length > 0) {
        for (const row of tplRows[0].values) {
          const ntid = String(row[0]);
          const ord = Number(row[1]) || 0;
          const name = String(row[2] ?? '');
          const cfg = row[3] instanceof Uint8Array ? row[3] : null;
          let front = '';
          let back = '';
          if (cfg && cfg.byteLength > 0) {
            try {
              const decoded = parseAnkiTemplateConfigProtobuf(cfg);
              front = decoded.front;
              back = decoded.back;
            } catch {
              // fallback below
            }
          }
          const list = tplsByNt.get(ntid) ?? [];
          list.push({ ordinal: ord, name, front, back });
          tplsByNt.set(ntid, list);
        }
      }

      if (ntRows.length > 0) {
        for (const row of ntRows[0].values) {
          const id = String(row[0]);
          const name = String(row[1] ?? '');
          const cfg = row[2] instanceof Uint8Array ? row[2] : null;
          const kind = cfg ? parseAnkiNotetypeKindProtobuf(cfg) : 'normal';
          const ntFields = fieldsByNt.get(id) ?? ['Front', 'Back'];
          const ntTpls = tplsByNt.get(id) ?? [];
          notetypes.push({
            id,
            name,
            kind,
            fields: ntFields,
            templates: ntTpls,
          });
        }
      }
    } catch {
      // fallback ниже
    }
  }
  if (notetypes.length === 0) {
    // Классическая схема (JSON в col.models)
    try {
      const colModelsRes = db.exec('SELECT models FROM col LIMIT 1');
      const rawModels = colModelsRes.length > 0 ? colModelsRes[0].values[0]?.[0] : null;
      if (rawModels && typeof rawModels === 'string' && rawModels.trim()) {
        const modelsJson = JSON.parse(stripUtf8Bom(rawModels)) as Record<
          string,
          {
            id?: number | string;
            name?: string;
            type?: number;
            flds?: Array<{ name?: string; ord?: number }>;
            tmpls?: Array<{ name?: string; ord?: number; qfmt?: string; afmt?: string }>;
          }
        >;
        for (const [key, m] of Object.entries(modelsJson ?? {})) {
          if (!m || typeof m !== 'object') continue;
          const id = String(m.id ?? key);
          const sortedFields = [...(m.flds ?? [])]
            .sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0))
            .map((f) => String(f.name ?? 'Field'));
          const sortedTpls = [...(m.tmpls ?? [])]
            .sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0))
            .map((t, idx) => ({
              ordinal: t.ord ?? idx,
              name: String(t.name ?? `Card ${idx + 1}`),
              front: String(t.qfmt ?? ''),
              back: String(t.afmt ?? ''),
            }));
          notetypes.push({
            id,
            name: String(m.name ?? 'Model'),
            kind: m.type === 1 ? 'cloze' : 'normal',
            fields: sortedFields,
            templates: sortedTpls,
          });
        }
      }
    } catch {
      warnings.push('Не удалось разобрать модели заметок col.models.');
    }
  }

  // === Notes ===
  const notes: RawAnkiNote[] = [];
  const noteRes = db.exec('SELECT id, guid, mid, mod, tags, flds FROM notes');
  if (noteRes.length > 0) {
    for (const row of noteRes[0].values) {
      notes.push({
        id: String(row[0]),
        guid: String(row[1] ?? ''),
        mid: String(row[2]),
        modSec: Number(row[3]) || 0,
        tags: String(row[4] ?? ''),
        flds: String(row[5] ?? ''),
      });
    }
  }

  // === Cards ===
  const cards: RawAnkiCard[] = [];
  const cardRes = db.exec(
    'SELECT id, nid, did, ord, mod, type, queue, due, ivl, factor, reps, lapses FROM cards',
  );
  if (cardRes.length > 0) {
    for (const row of cardRes[0].values) {
      cards.push({
        id: String(row[0]),
        nid: String(row[1]),
        did: String(row[2]),
        ord: Number(row[3]) || 0,
        modSec: Number(row[4]) || 0,
        type: Number(row[5]) || 0,
        queue: Number(row[6]) || 0,
        due: Number(row[7]) || 0,
        ivl: Number(row[8]) || 0,
        factor: Number(row[9]) || 0,
        reps: Number(row[10]) || 0,
        lapses: Number(row[11]) || 0,
      });
    }
  }

  const { mediaMap, mediaSizes } = parseMediaTable(mediaBytes, format);

  if (notes.length === 0) {
    warnings.push('В архиве не найдено ни одной заметки.');
  }

  return {
    format,
    colCreationSec,
    decks,
    notetypes,
    notes,
    cards,
    mediaMap,
    mediaSizesFromProto: mediaSizes,
    warnings,
  };
}

async function openCollectionFromApkg(
  file: File,
  baseUrl: string,
  wasmBinary?: ArrayBuffer,
): Promise<{
  parsed: ParsedAnkiCollection;
  entrySizes: Map<string, number>;
  allEntryNames: Set<string>;
}> {
  post({ type: 'stage', message: 'Чтение структуры .apkg…', percent: 10 });

  const { allEntryNames, entrySizes, extracted } = await indexZipEntries(
    file,
    (name) => {
      const norm = name.replace(/^\.\//, '').trim().toLowerCase();
      return (
        norm === 'collection.anki21b' ||
        norm === 'collection.anki21' ||
        norm === 'collection.anki2' ||
        norm === 'media'
      );
    },
  );

  const chosen = chooseCollectionEntry(allEntryNames);
  if (!chosen) {
    extracted.clear();
    throw new Error(
      'Внутри архива не найдена база Anki (collection.anki21b, collection.anki21 или collection.anki2).',
    );
  }

  const rawDbBytes = extracted.get(chosen.entryName);
  if (!rawDbBytes) {
    extracted.clear();
    throw new Error(`Не удалось извлечь ${chosen.entryName} из архива.`);
  }

  const mediaEntryName = Array.from(extracted.keys()).find(
    (k) => k.replace(/^\.\//, '').trim().toLowerCase() === 'media',
  );
  const rawMediaBytes = mediaEntryName ? extracted.get(mediaEntryName) : undefined;
  extracted.clear();

  post({
    type: 'stage',
    message:
      chosen.format === 'anki21b' || hasZstdMagic(rawDbBytes)
        ? 'Распаковка Zstandard и загрузка SQLite…'
        : 'Загрузка базы SQLite…',
    percent: 35,
  });

  // Всегда проверяем магические байты Zstandard (28 b5 2f fd)
  const dbBytes = maybeDecompressZstd(rawDbBytes);

  const SQL = await getSqlJs(baseUrl, wasmBinary);
  const db = new SQL.Database(dbBytes);
  try {
    const parsed = readAnkiCollectionFromDb(db, chosen.format, rawMediaBytes);
    return { parsed, entrySizes, allEntryNames };
  } finally {
    db.close();
  }
}

function buildReverseMediaLookup(mediaMap: Map<string, string>): Map<string, string> {
  const nameToZipKey = new Map<string, string>();
  for (const [zipKey, originalName] of mediaMap.entries()) {
    for (const key of buildMediaLookupKeys(originalName)) {
      if (!nameToZipKey.has(key)) {
        nameToZipKey.set(key, zipKey);
      }
    }
  }
  return nameToZipKey;
}

function lookupZipKey(reverseMedia: Map<string, string>, name: string): string | undefined {
  for (const key of buildMediaLookupKeys(name)) {
    const found = reverseMedia.get(key);
    if (found) return found;
  }
  return undefined;
}

async function handleAnalyze(
  file: File,
  existingNoteGuids: string[],
  baseUrl: string,
  wasmBinary?: ArrayBuffer,
): Promise<void> {
  const { parsed, entrySizes } = await openCollectionFromApkg(file, baseUrl, wasmBinary);
  post({ type: 'stage', message: 'Анализ колод и медиафайлов…', percent: 75 });

  const existingGuids = new Set(existingNoteGuids);
  const notetypeMap = new Map(parsed.notetypes.map((n) => [n.id, n]));
  const noteById = new Map(parsed.notes.map((n) => [n.id, n]));
  const reverseMedia = buildReverseMediaLookup(parsed.mediaMap);

  const deckPreviews: ApkgDeckPreview[] = [];
  const usedGlobalMediaKeys = new Set<string>();
  const globalNoteIds = new Set<string>();
  const globalDupGuids = new Set<string>();

  for (const deck of parsed.decks) {
    const deckCards = parsed.cards.filter((c) => c.did === deck.id);
    if (deckCards.length === 0) continue;

    const noteIds = new Set(deckCards.map((c) => c.nid));
    const deckNotes: RawAnkiNote[] = [];
    let dupCount = 0;

    for (const nid of noteIds) {
      const note = noteById.get(nid);
      if (!note) continue;
      deckNotes.push(note);
      globalNoteIds.add(nid);
      if (note.guid && existingGuids.has(note.guid)) {
        dupCount++;
        globalDupGuids.add(note.guid);
      }
    }

    const mediaNames = collectNoteMediaNames(deckNotes, notetypeMap);
    const deckMediaKeys = new Set<string>();
    let mediaBytes = 0;
    for (const name of mediaNames) {
      const key = lookupZipKey(reverseMedia, name);
      if (key && !deckMediaKeys.has(key)) {
        deckMediaKeys.add(key);
        usedGlobalMediaKeys.add(key);
        mediaBytes += parsed.mediaSizesFromProto.get(key) ?? entrySizes.get(key) ?? 0;
      }
    }

    deckPreviews.push({
      ankiDeckId: deck.id,
      name: deck.name.split('::').pop() ?? deck.name,
      path: deck.name,
      noteCount: deckNotes.length,
      cardCount: deckCards.length,
      duplicateNoteCount: dupCount,
      mediaCount: deckMediaKeys.size,
      mediaBytes,
    });
  }

  let totalMediaBytes = 0;
  for (const key of usedGlobalMediaKeys) {
    totalMediaBytes += parsed.mediaSizesFromProto.get(key) ?? entrySizes.get(key) ?? 0;
  }

  const totalCards = deckPreviews.reduce((s, d) => s + d.cardCount, 0);
  const warnings = [...parsed.warnings];
  if (totalMediaBytes > 400 * 1024 * 1024) {
    warnings.push(
      'Объём медиафайлов превышает 400 МБ — репозиторий GitHub может приблизиться к лимиту 500 МБ.',
    );
  }

  const result: ApkgAnalyzeResult = {
    format: parsed.format,
    decks: deckPreviews.sort((a, b) => a.path.localeCompare(b.path)),
    totalNotes: globalNoteIds.size,
    totalCards,
    totalDuplicates: globalDupGuids.size,
    totalMediaFiles: usedGlobalMediaKeys.size,
    totalMediaBytes,
    warnings,
  };

  post({ type: 'analyze_done', result });
}

async function handleImport(
  file: File,
  options: Extract<ApkgWorkerRequest, { type: 'import' }>['options'],
): Promise<void> {
  const nowMs = Date.now();
  const { parsed } = await openCollectionFromApkg(file, options.baseUrl, options.wasmBinary);
  const selectedDeckIds = new Set(options.selectedAnkiDeckIds);
  const notetypeMap = new Map(parsed.notetypes.map((n) => [n.id, n]));
  const reverseMedia = buildReverseMediaLookup(parsed.mediaMap);

  const selectedCards = parsed.cards.filter((c) => selectedDeckIds.has(c.did));
  const selectedNoteIds = new Set(selectedCards.map((c) => c.nid));
  const existingGuids = new Set(options.existingNoteGuids);

  const selectedNotes = parsed.notes.filter((n) => selectedNoteIds.has(n.id));
  const notesToConvert = selectedNotes.filter((n) => !n.guid || !existingGuids.has(n.guid));

  // Собираем необходимые медиафайлы только для новых заметок
  const referencedMediaNames = collectNoteMediaNames(notesToConvert, notetypeMap);
  const zipKeyToNames = new Map<string, string[]>();
  for (const name of referencedMediaNames) {
    const zipKey = lookupZipKey(reverseMedia, name);
    if (!zipKey) continue;
    const orig = parsed.mediaMap.get(zipKey) ?? name;
    if (!isSupportedMediaFilename(orig)) continue;
    const list = zipKeyToNames.get(zipKey) ?? [];
    if (!list.includes(orig)) list.push(orig);
    if (!list.includes(name)) list.push(name);
    zipKeyToNames.set(zipKey, list);
  }

  const nameToSha256 = new Map<string, string>();
  const mediaIndexMap = new Map<string, MediaIndexEntry>();
  let mediaExtracted = 0;
  let mediaBytesTotal = 0;
  const totalMediaCount = zipKeyToNames.size;

  if (totalMediaCount > 0) {
    post({
      type: 'stage',
      message: `Извлечение медиафайлов (0/${totalMediaCount})…`,
      percent: 45,
    });

    const targetKeys = new Set(zipKeyToNames.keys());
    await extractZipSubset(file, targetKeys, async (zipKey, rawBytes) => {
      const names = zipKeyToNames.get(zipKey) ?? [];
      const primaryName = parsed.mediaMap.get(zipKey) ?? names[0] ?? `${zipKey}.bin`;
      // Проверяем магические байты Zstandard (28 b5 2f fd) у КАЖДОГО отдельного медиафайла
      const decodedBytes = maybeDecompressZstd(rawBytes);
      const sha256 = await computeSha256Hex(decodedBytes);
      const { ext, mimeType } = detectMediaMime(primaryName);
      const repoPath = buildMediaRepoPath(sha256, ext);

      for (const nm of names) {
        for (const key of buildMediaLookupKeys(nm)) {
          nameToSha256.set(key, sha256);
        }
      }

      mediaExtracted++;
      const existingEntry = mediaIndexMap.get(sha256);
      if (existingEntry) {
        existingEntry.originalNames = mergeMediaOriginalNames(
          existingEntry.originalNames,
          names,
        );
      } else {
        const entry: MediaIndexEntry = {
          sha256,
          path: repoPath,
          ext,
          mimeType,
          size: decodedBytes.byteLength,
          originalNames: mergeMediaOriginalNames([], names),
          createdAt: nowMs,
        };
        mediaIndexMap.set(sha256, entry);
        mediaBytesTotal += decodedBytes.byteLength;

        const transferBuf = new Uint8Array(decodedBytes.byteLength);
        transferBuf.set(decodedBytes);

        post(
          {
            type: 'media_blob',
            payload: {
              sha256,
              ext,
              mimeType,
              size: decodedBytes.byteLength,
              path: repoPath,
              originalNames: entry.originalNames,
              bytes: transferBuf.buffer,
            },
            current: mediaExtracted,
            total: totalMediaCount,
          },
          [transferBuf.buffer],
        );
      }
    });
  }

  post({ type: 'stage', message: 'Импорт заметок и карточек…', percent: 75 });

  // Строим колоды и типы заметок
  const { newDecks, ankiDeckIdToLocalId } = buildDecksFromAnki(
    parsed.decks,
    selectedDeckIds,
    options.existingDecks,
    options.defaultPresetId,
    nowMs,
  );

  const usedNotetypeIds = new Set(notesToConvert.map((n) => n.mid));
  const convertedNotetypes = parsed.notetypes
    .filter((nt) => usedNotetypeIds.has(nt.id))
    .map((nt) => convertAnkiNotetype(nt, nowMs));

  const cardsByNoteId = new Map<string, RawAnkiCard[]>();
  for (const c of selectedCards) {
    const list = cardsByNoteId.get(c.nid) ?? [];
    list.push(c);
    cardsByNoteId.set(c.nid, list);
  }

  const BATCH_SIZE = 80;
  let nextNewOrder = options.maxNewOrder + 1;
  let totalSkipped = 0;
  let totalImportedNotes = 0;
  let totalImportedCards = 0;
  const mediaIndexEntries = Array.from(mediaIndexMap.values());

  for (let i = 0; i < selectedNotes.length; i += BATCH_SIZE) {
    const slice = selectedNotes.slice(i, i + BATCH_SIZE);
    const batch = convertNotesBatch(
      slice,
      cardsByNoteId,
      notetypeMap,
      ankiDeckIdToLocalId,
      nameToSha256,
      existingGuids,
      {
        importProgress: options.importProgress,
        startingEase: options.startingEase,
        colCreationSec: parsed.colCreationSec,
        rolloverHour: options.rolloverHour,
        nextNewOrder,
        nowMs,
      },
    );

    nextNewOrder = batch.nextNewOrder;
    totalSkipped += batch.skippedDuplicates;
    totalImportedNotes += batch.notes.length;
    totalImportedCards += batch.cards.length;

    post({
      type: 'import_batch',
      payload: {
        decks: i === 0 ? newDecks : [],
        noteTypes: i === 0 ? convertedNotetypes : [],
        notes: batch.notes,
        cards: batch.cards,
        mediaIndexEntries: i === 0 ? mediaIndexEntries : [],
        processedNotes: Math.min(i + BATCH_SIZE, selectedNotes.length),
        totalNotes: selectedNotes.length,
        skippedDuplicates: totalSkipped,
      },
      current: Math.min(i + BATCH_SIZE, selectedNotes.length),
      total: selectedNotes.length,
    });
  }

  // Если архив был пустой по заметкам но имел колоды
  if (selectedNotes.length === 0 && newDecks.length > 0) {
    post({
      type: 'import_batch',
      payload: {
        decks: newDecks,
        noteTypes: convertedNotetypes,
        notes: [],
        cards: [],
        mediaIndexEntries,
        processedNotes: 0,
        totalNotes: 0,
        skippedDuplicates: 0,
      },
      current: 0,
      total: 0,
    });
  }

  post({
    type: 'import_done',
    summary: {
      decksCreated: newDecks.length,
      noteTypesCreated: convertedNotetypes.length,
      notesImported: totalImportedNotes,
      cardsImported: totalImportedCards,
      skippedDuplicates: totalSkipped,
      mediaExtracted: mediaIndexMap.size,
      mediaBytes: mediaBytesTotal,
    },
  });
}

ctx.onmessage = (event: MessageEvent<ApkgWorkerRequest>) => {
  const msg = event.data;
  const run =
    msg.type === 'analyze'
      ? handleAnalyze(msg.file, msg.existingNoteGuids, msg.baseUrl, msg.wasmBinary)
      : handleImport(msg.file, msg.options);

  run.catch((err) => {
    post({
      type: 'error',
      message: err instanceof Error ? err.message : 'Не удалось обработать файл .apkg.',
    });
  });
};
