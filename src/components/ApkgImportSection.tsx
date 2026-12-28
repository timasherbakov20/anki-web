import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  FileArchive,
  FolderCheck,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Volume2,
} from 'lucide-react';
import {
  createId,
  type ApkgAnalyzeResult,
  type ApkgWorkerRequest,
  type ApkgWorkerResponse,
} from '../core';
import {
  deleteImportCheckpoint,
  saveImportCheckpoint,
  saveMediaWithQueue,
} from '../storage';
import type { AppRoute } from '../hooks/useHashRoute';
import { useApp } from '../state/AppContext';
import { useMediaUpload } from '../state/MediaUploadContext';
import { loadSqlWasmBinary } from '../utils/sqlWasm';
import { recordDiagnosticError } from '../services/diagnostics';

interface ApkgImportSectionProps {
  onNavigate?: (next: AppRoute) => void;
  externalFile?: { file: File; token: number } | null;
  fileInputTriggerToken?: number;
  onClearExternalFile?: () => void;
}

type WizardStep = 1 | 2 | 3;

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export const ApkgImportSection: React.FC<ApkgImportSectionProps> = ({
  onNavigate,
  externalFile,
  fileInputTriggerToken,
  onClearExternalFile,
}) => {
  const {
    meta,
    notes,
    cards,
    syncConfig,
    applyApkgImportBatch,
    rollbackApkgImport,
    triggerSyncDirty,
    showToast,
  } = useApp();
  const { stats, refreshQueue, startUpload, pauseUpload, clearCompleted } = useMediaUpload();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const cancelImportRef = useRef<(() => Promise<void>) | null>(null);

  const [step, setStep] = useState<WizardStep>(() => (stats.pending > 0 ? 3 : 1));
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [stageMessage, setStageMessage] = useState<string>('');
  const [stagePercent, setStagePercent] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  const [analysis, setAnalysis] = useState<ApkgAnalyzeResult | null>(null);
  const [selectedDeckIds, setSelectedDeckIds] = useState<Set<string>>(new Set());
  const [importProgressFlag, setImportProgressFlag] = useState(false);

  // Step 2 progress
  const [importing, setImporting] = useState(false);
  const [mediaExtracted, setMediaExtracted] = useState(0);
  const [mediaTotal, setMediaTotal] = useState(0);
  const [notesProcessed, setNotesProcessed] = useState(0);
  const [notesTotal, setNotesTotal] = useState(0);
  const [importSummary, setImportSummary] = useState<{
    decksCreated: number;
    notesImported: number;
    cardsImported: number;
    skippedDuplicates: number;
    mediaExtracted: number;
    mediaBytes: number;
  } | null>(null);

  const terminateWorker = () => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
  };

  useEffect(() => () => terminateWorker(), []);

  // Если при открытии настроек уже есть незавершённая очередь медиа — показываем шаг 3
  useEffect(() => {
    if (!selectedFile && !importing && stats.pending > 0 && step === 1) {
      setStep(3);
    }
  }, [selectedFile, importing, stats.pending, step]);

  const existingNoteGuids = useMemo(
    () => notes.map((n) => n.guid).filter((g): g is string => Boolean(g)),
    [notes],
  );

  const selectedSummary = useMemo(() => {
    if (!analysis) return { notes: 0, cards: 0, dups: 0, media: 0, bytes: 0 };
    const chosen = analysis.decks.filter((d) => selectedDeckIds.has(d.ankiDeckId));
    return {
      notes: chosen.reduce((s, d) => s + d.noteCount, 0),
      cards: chosen.reduce((s, d) => s + d.cardCount, 0),
      dups: chosen.reduce((s, d) => s + d.duplicateNoteCount, 0),
      media: chosen.reduce((s, d) => s + d.mediaCount, 0),
      bytes: chosen.reduce((s, d) => s + d.mediaBytes, 0),
    };
  }, [analysis, selectedDeckIds]);

  const createWorker = () => {
    terminateWorker();
    const worker = new Worker(new URL('../workers/apkg.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;
    return worker;
  };

  const analyzeApkgFile = async (file: File) => {
    setSelectedFile(file);
    setAnalysis(null);
    setError(null);
    setImportSummary(null);
    setStep(1);
    setAnalyzing(true);
    setStageMessage('Загрузка движка SQLite…');
    setStagePercent(5);

    let wasmBinary: ArrayBuffer;
    try {
      wasmBinary = await loadSqlWasmBinary();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Не удалось загрузить движок SQLite (sql-wasm.wasm).';
      setAnalyzing(false);
      setError(msg);
      return;
    }

    setStageMessage('Запуск анализа в Web Worker…');
    setStagePercent(12);

    const worker = createWorker();
    worker.onmessage = (ev: MessageEvent<ApkgWorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'stage') {
        setStageMessage(msg.message);
        if (typeof msg.percent === 'number') setStagePercent(msg.percent);
      } else if (msg.type === 'analyze_done') {
        setAnalyzing(false);
        setAnalysis(msg.result);
        setSelectedDeckIds(new Set(msg.result.decks.map((d) => d.ankiDeckId)));
        setStageMessage('');
        setStagePercent(100);
        terminateWorker();
      } else if (msg.type === 'error') {
        setAnalyzing(false);
        setError(msg.message);
        void recordDiagnosticError({ stage: 'apkg', message: `Анализ .apkg: ${msg.message}` });
        terminateWorker();
      }
    };
    worker.onerror = (ev) => {
      const msg = ev.message || 'Ошибка Web Worker при разборе .apkg.';
      setAnalyzing(false);
      setError(msg);
      void recordDiagnosticError({ stage: 'apkg', message: msg });
      terminateWorker();
    };

    const req: ApkgWorkerRequest = {
      type: 'analyze',
      file,
      existingNoteGuids,
      baseUrl: import.meta.env.BASE_URL || './',
      wasmBinary,
    };
    worker.postMessage(req, [wasmBinary]);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void analyzeApkgFile(file);
  };

  const lastExternalTokenRef = useRef<number | null>(null);
  useEffect(() => {
    if (externalFile && externalFile.token !== lastExternalTokenRef.current) {
      lastExternalTokenRef.current = externalFile.token;
      void analyzeApkgFile(externalFile.file);
    }
  }, [externalFile]);

  const lastTriggerTokenRef = useRef<number>(fileInputTriggerToken ?? 0);
  useEffect(() => {
    if (
      typeof fileInputTriggerToken === 'number' &&
      fileInputTriggerToken > 0 &&
      fileInputTriggerToken !== lastTriggerTokenRef.current
    ) {
      lastTriggerTokenRef.current = fileInputTriggerToken;
      fileInputRef.current?.click();
    }
  }, [fileInputTriggerToken]);

  const toggleDeck = (ankiDeckId: string) => {
    setSelectedDeckIds((prev) => {
      const next = new Set(prev);
      if (next.has(ankiDeckId)) next.delete(ankiDeckId);
      else next.add(ankiDeckId);
      return next;
    });
  };

  const handleStartImport = async () => {
    if (!selectedFile || !analysis || !meta || selectedDeckIds.size === 0) return;

    const checkpointId = createId('imp');
    setStep(2);
    setImporting(true);
    setError(null);
    setMediaExtracted(0);
    setMediaTotal(0);
    setNotesProcessed(0);
    setNotesTotal(selectedSummary.notes);
    setStageMessage('Загрузка движка SQLite…');
    setStagePercent(5);

    let wasmBinary: ArrayBuffer;
    try {
      wasmBinary = await loadSqlWasmBinary();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Не удалось загрузить движок SQLite (sql-wasm.wasm).';
      setImporting(false);
      setStep(1);
      setError(msg);
      return;
    }

    setStageMessage('Подготовка импорта…');
    setStagePercent(10);

    const maxNewOrder = cards.reduce((m, c) => Math.max(m, c.newOrder ?? 0), 0);
    const defaultPreset = meta.presets[0];
    const hasGitHub = Boolean(syncConfig?.token && syncConfig.owner && syncConfig.repo);

    // Трекинг записанных сущностей для безопасного отката при отмене или ошибке
    const existingDeckIds = new Set(meta.decks.map((d) => d.id));
    const existingNtIds = new Set(meta.noteTypes.map((nt) => nt.id));
    const createdDeckIds: string[] = [];
    const createdNtIds: string[] = [];
    const createdNoteIds: string[] = [];
    const createdCardIds: string[] = [];
    let aborted = false;
    let chain = Promise.resolve();
    let mediaCount = 0;

    const abortAndRollback = async (reason?: string, logError = true) => {
      if (aborted) return;
      aborted = true;
      terminateWorker();
      cancelImportRef.current = null;

      try {
        await chain.catch(() => undefined);
        if (
          createdDeckIds.length > 0 ||
          createdNtIds.length > 0 ||
          createdNoteIds.length > 0 ||
          createdCardIds.length > 0
        ) {
          await rollbackApkgImport({
            deckIds: createdDeckIds,
            noteTypeIds: createdNtIds,
            noteIds: createdNoteIds,
            cardIds: createdCardIds,
            checkpointId,
          });
        } else {
          await deleteImportCheckpoint(checkpointId);
        }
      } catch {
        // ignore rollback cleanup errors
      }

      setImporting(false);
      setStep(1);
      if (reason) {
        setError(reason);
        if (logError) {
          void recordDiagnosticError({ stage: 'apkg', message: `Импорт .apkg: ${reason}` });
        }
      } else {
        showToast('Импорт отменён, частичные данные удалены');
      }
    };

    cancelImportRef.current = () => abortAndRollback(undefined, false);

    const worker = createWorker();
    worker.onmessage = (ev: MessageEvent<ApkgWorkerResponse>) => {
      if (aborted) return;
      const msg = ev.data;
      if (msg.type === 'stage') {
        setStageMessage(msg.message);
        if (typeof msg.percent === 'number') setStagePercent(msg.percent);
      } else if (msg.type === 'media_blob') {
        mediaCount = msg.current;
        setMediaExtracted(msg.current);
        setMediaTotal(msg.total);
        setStageMessage(`Сохранение медиа (${msg.current}/${msg.total})…`);
        setStagePercent(45 + Math.round((msg.current / Math.max(1, msg.total)) * 28));

        chain = chain
          .then(async () => {
            if (aborted) return;
            const blob = new Blob([msg.payload.bytes], { type: msg.payload.mimeType });
            await saveMediaWithQueue(
              {
                sha256: msg.payload.sha256,
                path: msg.payload.path,
                ext: msg.payload.ext,
                mimeType: msg.payload.mimeType,
                size: msg.payload.size,
                originalNames: msg.payload.originalNames,
                createdAt: Date.now(),
              },
              blob,
              hasGitHub,
            );
          })
          .catch((err) => {
            void abortAndRollback(
              err instanceof Error ? `Ошибка сохранения медиа: ${err.message}` : 'Ошибка сохранения медиа.',
            );
          });
      } else if (msg.type === 'import_batch') {
        setNotesProcessed(msg.current);
        setNotesTotal(msg.total);
        setStageMessage(`Запись карточек (${msg.current}/${msg.total})…`);
        setStagePercent(75 + Math.round((msg.current / Math.max(1, msg.total)) * 24));

        chain = chain
          .then(async () => {
            if (aborted) return;
            for (const d of msg.payload.decks) {
              if (!existingDeckIds.has(d.id)) createdDeckIds.push(d.id);
            }
            for (const nt of msg.payload.noteTypes) {
              if (!existingNtIds.has(nt.id)) createdNtIds.push(nt.id);
            }
            for (const n of msg.payload.notes) createdNoteIds.push(n.id);
            for (const c of msg.payload.cards) createdCardIds.push(c.id);

            await applyApkgImportBatch({
              decks: msg.payload.decks,
              noteTypes: msg.payload.noteTypes,
              notes: msg.payload.notes,
              cards: msg.payload.cards,
              mediaIndexEntries: msg.payload.mediaIndexEntries,
            });
            await saveImportCheckpoint({
              id: checkpointId,
              fileName: selectedFile.name,
              processedNotes: msg.current,
              totalNotes: msg.total,
              mediaExtracted: mediaCount,
              updatedAt: Date.now(),
            });
          })
          .catch((err) => {
            void abortAndRollback(
              err instanceof Error
                ? `Ошибка записи карточек в IndexedDB: ${err.message}`
                : 'Ошибка записи карточек в IndexedDB.',
            );
          });
      } else if (msg.type === 'import_done') {
        chain = chain
          .then(async () => {
            if (aborted) return;
            cancelImportRef.current = null;
            await deleteImportCheckpoint(checkpointId);
            await refreshQueue();
            triggerSyncDirty();
            setImportSummary(msg.summary);
            setImporting(false);
            setStagePercent(100);
            setStep(3);
            terminateWorker();
            showToast(`Импортировано карточек: ${msg.summary.cardsImported}`);
            if (hasGitHub && msg.summary.mediaExtracted > 0) {
              void startUpload();
            }
          })
          .catch((err) => {
            void abortAndRollback(
              err instanceof Error ? err.message : 'Ошибка завершения импорта в IndexedDB.',
            );
          });
      } else if (msg.type === 'error') {
        void abortAndRollback(msg.message);
      }
    };

    worker.onerror = (ev) => {
      void abortAndRollback(ev.message || 'Ошибка Web Worker во время импорта.');
    };

    const req: ApkgWorkerRequest = {
      type: 'import',
      file: selectedFile,
      options: {
        selectedAnkiDeckIds: Array.from(selectedDeckIds),
        importProgress: importProgressFlag,
        existingNoteGuids,
        existingDecks: meta.decks.map((d) => ({
          id: d.id,
          name: d.name,
          parentId: d.parentId,
        })),
        defaultPresetId: meta.settings.defaultPresetId || defaultPreset.id,
        startingEase: defaultPreset.startingEase,
        rolloverHour: meta.settings.rolloverHour,
        maxNewOrder,
        baseUrl: import.meta.env.BASE_URL || './',
        wasmBinary,
      },
    };
    worker.postMessage(req, [wasmBinary]);
  };

  const resetWizard = () => {
    terminateWorker();
    setSelectedFile(null);
    setAnalysis(null);
    setImportSummary(null);
    setError(null);
    setAnalyzing(false);
    setImporting(false);
    setStageMessage('');
    setStagePercent(0);
    setStep(1);
    onClearExternalFile?.();
  };

  const hasGitHub = Boolean(syncConfig?.token && syncConfig.owner && syncConfig.repo);
  const uploadPercent =
    stats.total > 0 ? Math.min(100, Math.round((stats.done / stats.total) * 100)) : 0;

  return (
    <section
      className="surface-card"
      style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}
      aria-labelledby="apkg-import-heading"
    >
      {/* Header */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <FileArchive size={18} style={{ color: 'var(--accent)' }} />
          <h2 id="apkg-import-heading" style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
            Импорт .apkg и медиа
          </h2>
        </div>

        {/* Minimal 3-step indicator */}
        <div
          className="tnum"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--text-muted)',
          }}
        >
          <span style={{ color: step === 1 ? 'var(--accent)' : undefined }}>1. Анализ</span>
          <span aria-hidden="true">·</span>
          <span style={{ color: step === 2 ? 'var(--accent)' : undefined }}>2. Импорт</span>
          <span aria-hidden="true">·</span>
          <span style={{ color: step === 3 ? 'var(--accent)' : undefined }}>3. Выгрузка</span>
        </div>
      </div>

      {/* Step 1: Select & Analyze */}
      {step === 1 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
            Поддерживаются форматы <strong>collection.anki2</strong>, <strong>anki21</strong> и современный <strong>anki21b</strong> (Zstandard + protobuf). Разбор идёт в Web Worker без блокировки интерфейса; повторный импорт не создаёт дубли и не сбрасывает прогресс.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={analyzing}
              onClick={() => fileInputRef.current?.click()}
            >
              {analyzing ? <Loader2 size={16} className="animate-spin" /> : <FileArchive size={16} />}
              <span>{selectedFile ? 'Выбрать другой .apkg' : 'Выбрать файл .apkg'}</span>
            </button>
            {selectedFile && (
              <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                {selectedFile.name} ({formatBytes(selectedFile.size)})
              </span>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".apkg,application/zip"
              style={{ display: 'none' }}
              onChange={handleFileChange}
            />
          </div>

          {analyzing && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{stageMessage}</div>
              <div
                style={{
                  height: 6,
                  borderRadius: 999,
                  backgroundColor: 'var(--bg-surface-subtle)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${stagePercent}%`,
                    backgroundColor: 'var(--accent)',
                    transition: 'width 200ms ease',
                  }}
                />
              </div>
            </div>
          )}

          {analysis && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                padding: 14,
                borderRadius: 12,
                backgroundColor: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 14,
                  fontSize: 13,
                  color: 'var(--text-secondary)',
                }}
              >
                <span>
                  Формат: <strong style={{ color: 'var(--text-primary)' }}>{analysis.format}</strong>
                </span>
                <span className="tnum">
                  Заметок: <strong style={{ color: 'var(--text-primary)' }}>{selectedSummary.notes}</strong>
                </span>
                <span className="tnum">
                  Карточек: <strong style={{ color: 'var(--text-primary)' }}>{selectedSummary.cards}</strong>
                </span>
                <span className="tnum">
                  Медиа: <strong style={{ color: 'var(--text-primary)' }}>{selectedSummary.media}</strong>{' '}
                  ({formatBytes(selectedSummary.bytes)})
                </span>
                {selectedSummary.dups > 0 && (
                  <span className="tnum" style={{ color: 'var(--srs-learning)' }}>
                    Дублей по guid: <strong>{selectedSummary.dups}</strong> (будут пропущены)
                  </span>
                )}
              </div>

              {analysis.warnings.map((w, idx) => (
                <div
                  key={idx}
                  role="status"
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    fontSize: 12,
                    padding: '8px 10px',
                    borderRadius: 8,
                    backgroundColor: 'var(--srs-learning-soft)',
                    color: 'var(--srs-learning)',
                  }}
                >
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                  <span>{w}</span>
                </div>
              ))}

              {/* Deck Selection */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }}>
                  Колоды в архиве ({analysis.decks.length}):
                </div>
                {analysis.decks.map((d) => (
                  <label
                    key={d.ankiDeckId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '8px 10px',
                      borderRadius: 8,
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      cursor: 'pointer',
                      fontSize: 13,
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <input
                        type="checkbox"
                        style={{ width: 16, height: 16, accentColor: 'var(--accent)', flexShrink: 0 }}
                        checked={selectedDeckIds.has(d.ankiDeckId)}
                        onChange={() => toggleDeck(d.ankiDeckId)}
                      />
                      <span
                        style={{
                          fontWeight: 600,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={d.path}
                      >
                        {d.path.replace(/::/g, ' / ')}
                      </span>
                    </span>
                    <span className="tnum" style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>
                      {d.cardCount} карт.
                      {d.mediaCount > 0 ? ` · ${d.mediaCount} медиа` : ''}
                    </span>
                  </label>
                ))}
              </div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  fontSize: 13,
                  cursor: 'pointer',
                  paddingTop: 4,
                }}
              >
                <input
                  type="checkbox"
                  style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
                  checked={importProgressFlag}
                  onChange={(e) => setImportProgressFlag(e.target.checked)}
                />
                <span>
                  Импортировать прогресс повторений из Anki (если выключено — все карточки стартуют как новые)
                </span>
              </label>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={selectedDeckIds.size === 0}
                  onClick={() => void handleStartImport()}
                >
                  <FolderCheck size={16} />
                  <span>Импортировать ({selectedSummary.cards} карт.)</span>
                </button>
                <button type="button" className="btn btn-ghost" onClick={resetWizard}>
                  Сбросить
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Step 2: Local Batch Import */}
      {step === 2 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 600 }}>
            <Loader2 size={16} className="animate-spin" style={{ color: 'var(--accent)' }} />
            <span>{stageMessage || 'Импорт в локальную базу IndexedDB…'}</span>
          </div>

          <div
            style={{
              height: 8,
              borderRadius: 999,
              backgroundColor: 'var(--bg-surface-subtle)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${stagePercent}%`,
                backgroundColor: 'var(--accent)',
                transition: 'width 180ms ease',
              }}
            />
          </div>

          <div
            className="tnum"
            style={{ display: 'flex', flexWrap: 'wrap', gap: 16, fontSize: 12, color: 'var(--text-muted)' }}
          >
            {mediaTotal > 0 && (
              <span>
                Медиафайлы: {mediaExtracted} / {mediaTotal}
              </span>
            )}
            <span>
              Заметки: {notesProcessed} / {notesTotal}
            </span>
          </div>

          <div>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void cancelImportRef.current?.()}
            >
              Отменить импорт
            </button>
          </div>
        </div>
      )}

      {/* Step 3: Background Media Upload */}
      {step === 3 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {importSummary && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13,
                padding: '10px 12px',
                borderRadius: 10,
                backgroundColor: 'var(--srs-review-soft)',
                color: 'var(--srs-review)',
              }}
            >
              <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
              <span>
                Готово локально: колод {importSummary.decksCreated}, заметок {importSummary.notesImported},
                карточек {importSummary.cardsImported}
                {importSummary.skippedDuplicates > 0
                  ? `, пропущено дублей ${importSummary.skippedDuplicates}`
                  : ''}
                {importSummary.mediaExtracted > 0
                  ? `, медиа ${importSummary.mediaExtracted} (${formatBytes(importSummary.mediaBytes)})`
                  : ''}
                .
              </span>
            </div>
          )}

          {stats.nearSizeLimit && (
            <div
              role="status"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                fontSize: 12,
                padding: '8px 12px',
                borderRadius: 10,
                backgroundColor: 'var(--srs-learning-soft)',
                color: 'var(--srs-learning)',
              }}
            >
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                Размер папки media/ приближается к 500 МБ ({formatBytes(Math.max(stats.remoteMediaBytes, stats.localMediaBytes))}). Рекомендуется следить за объёмом репозитория GitHub.
              </span>
            </div>
          )}

          {stats.total > 0 ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                padding: 14,
                borderRadius: 12,
                backgroundColor: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
                  <CloudUpload size={16} style={{ color: 'var(--accent)' }} />
                  <span>
                    {stats.pending === 0
                      ? 'Все медиафайлы выгружены в GitHub'
                      : stats.running
                        ? `Выгрузка медиа: ${stats.done} из ${stats.total}`
                        : stats.paused
                          ? `На паузе: ${stats.done} из ${stats.total}`
                          : `В очереди на выгрузку: ${stats.pending} из ${stats.total}`}
                  </span>
                </div>
                <span className="tnum" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }}>
                  {uploadPercent}%
                </span>
              </div>

              <div
                style={{
                  height: 7,
                  borderRadius: 999,
                  backgroundColor: 'var(--bg-surface-subtle)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${uploadPercent}%`,
                    backgroundColor: stats.pending === 0 ? 'var(--srs-review)' : 'var(--accent)',
                    transition: 'width 200ms ease',
                  }}
                />
              </div>

              <div
                className="tnum"
                style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12, color: 'var(--text-muted)' }}
              >
                {stats.totalBatches > 0 && (
                  <span>
                    Пакет: {Math.max(1, stats.currentBatch)} / {stats.totalBatches}
                  </span>
                )}
                {stats.skippedDuplicates > 0 && (
                  <span>Пропущено дублей: {stats.skippedDuplicates}</span>
                )}
                {stats.filesPerMin !== null && stats.running && (
                  <span>Скорость: ~{stats.filesPerMin} файл/мин</span>
                )}
                <span>Объём очереди: {formatBytes(stats.totalQueueBytes)}</span>
              </div>

              {stats.errorMessage && (
                <div role="alert" style={{ fontSize: 12, color: 'var(--rate-again)' }}>
                  {stats.errorMessage}
                </div>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {stats.pending > 0 && !stats.running && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!hasGitHub}
                    onClick={() => void startUpload()}
                  >
                    <Play size={15} />
                    <span>{stats.done > 0 ? 'Продолжить' : 'Выгрузить в GitHub'}</span>
                  </button>
                )}

                {stats.running && (
                  <button type="button" className="btn btn-secondary" onClick={pauseUpload}>
                    <Pause size={15} />
                    <span>Пауза</span>
                  </button>
                )}

                {onNavigate && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => onNavigate({ name: 'decks' })}
                  >
                    <Volume2 size={15} />
                    <span>Начать учить сейчас</span>
                  </button>
                )}

                {stats.pending === 0 && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      void clearCompleted();
                      resetWizard();
                    }}
                  >
                    <RotateCcw size={14} />
                    <span>Импортировать ещё</span>
                  </button>
                )}
              </div>

              {!hasGitHub && stats.pending > 0 && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Для выгрузки медиа подключите репозиторий в разделе «Синхронизация GitHub» выше.
                </div>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {onNavigate && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onNavigate({ name: 'decks' })}
                >
                  К колодам
                </button>
              )}
              <button type="button" className="btn btn-secondary" onClick={resetWizard}>
                Импортировать ещё .apkg
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <div
          role="alert"
          style={{
            fontSize: 13,
            color: 'var(--rate-again)',
            backgroundColor: 'var(--rate-again-soft)',
            padding: '10px 12px',
            borderRadius: 10,
          }}
        >
          {error}
        </div>
      )}
    </section>
  );
};
