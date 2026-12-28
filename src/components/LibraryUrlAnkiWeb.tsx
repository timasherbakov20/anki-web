import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Download,
  ExternalLink,
  FolderOpen,
  Link2,
  Loader2,
  Search,
} from 'lucide-react';
import {
  buildAnkiWebSearchUrl,
  formatFileSizeShort,
  validateApkgDownloadUrl,
  validateLibraryUrl,
} from '../core';
import {
  downloadApkgFromUrl,
  type ApkgDownloadProgress,
} from '../services/externalCatalog';

interface LibraryUrlAnkiWebProps {
  onApkgReady: (file: File) => void;
  onPickLocalFile: () => void;
  onAddCatalogUrl: (url: string) => Promise<void>;
}

const ANKIWEB_CHIPS = ['English', 'Russian English', 'Oxford', '10000 words', 'Grammar'];

export const LibraryUrlAnkiWeb: React.FC<LibraryUrlAnkiWebProps> = ({
  onApkgReady,
  onPickLocalFile,
  onAddCatalogUrl,
}) => {
  // === Direct URL download state ===
  const [urlInput, setUrlInput] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<ApkgDownloadProgress | null>(null);
  const [transformHint, setTransformHint] = useState<string | null>(null);
  const [confirmLargeBytes, setConfirmLargeBytes] = useState<number | null>(null);
  const [lfsFallbackUrl, setLfsFallbackUrl] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [errorFallbackUrl, setErrorFallbackUrl] = useState<string | null>(null);
  const [connectingCatalog, setConnectingCatalog] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // === AnkiWeb search state ===
  const [ankiQuery, setAnkiQuery] = useState('Russian English');

  useEffect(() => () => abortRef.current?.abort(), []);

  const resetUrlFeedback = () => {
    setUrlError(null);
    setErrorFallbackUrl(null);
    setLfsFallbackUrl(null);
    setConfirmLargeBytes(null);
    setTransformHint(null);
  };

  const handleLoadUrl = async (allowLarge = false) => {
    resetUrlFeedback();
    const check = validateApkgDownloadUrl(urlInput);
    if (!check.ok) {
      setUrlError(check.error);
      if (check.isInsecureHttp) {
        setErrorFallbackUrl(urlInput.trim());
      }
      return;
    }

    if (check.transformed && check.sourceHint) {
      setTransformHint(`Ссылка автоматически преобразована (${check.sourceHint})`);
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setDownloading(true);
    setProgress({ loadedBytes: 0, totalBytes: null, percent: null });

    const outcome = await downloadApkgFromUrl({
      url: check.url,
      allowLarge,
      signal: controller.signal,
      onProgress: (p) => setProgress(p),
    });

    setDownloading(false);
    setProgress(null);

    if (outcome.kind === 'cancelled') {
      return;
    }
    if (outcome.kind === 'confirm_large') {
      setConfirmLargeBytes(outcome.sizeBytes);
      return;
    }
    if (outcome.kind === 'lfs_pointer') {
      setLfsFallbackUrl(outcome.fallbackOpenUrl);
      return;
    }
    if (outcome.kind === 'error') {
      setUrlError(outcome.message);
      setErrorFallbackUrl(outcome.fallbackOpenUrl ?? check.originalUrl);
      return;
    }

    onApkgReady(outcome.file);
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setDownloading(false);
    setProgress(null);
  };

  const handleConnectAsIndexJson = async () => {
    resetUrlFeedback();
    const trimmed = urlInput.trim();
    const check = validateLibraryUrl(trimmed);
    if (!check.ok) {
      setUrlError(check.error);
      return;
    }
    setConnectingCatalog(true);
    try {
      await onAddCatalogUrl(check.url);
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : 'Не удалось подключить каталог index.json.');
    } finally {
      setConnectingCatalog(false);
    }
  };

  const ankiWebHref = buildAnkiWebSearchUrl(ankiQuery);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Card 1: Direct URL Download */}
      <section className="surface-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Link2 size={18} style={{ color: 'var(--accent)' }} />
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
            Прямой импорт по ссылке на .apkg
          </h2>
        </div>

        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
          Вставьте прямую <code>https://</code> ссылку на файл <code>.apkg</code>. Обычные ссылки GitHub (<code>github.com/…/blob/…</code> и <code>raw.github.com</code>) автоматически преобразуются в <code>raw.githubusercontent.com</code>.
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleLoadUrl(false);
          }}
          style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}
        >
          <input
            type="url"
            className="field-input"
            style={{ flex: '1 1 260px', minWidth: 0 }}
            placeholder="https://github.com/owner/repo/blob/main/deck.apkg"
            aria-label="HTTPS-ссылка на файл .apkg или index.json"
            value={urlInput}
            onChange={(e) => {
              setUrlInput(e.target.value);
              if (urlError || confirmLargeBytes || lfsFallbackUrl) resetUrlFeedback();
            }}
          />
          {downloading ? (
            <button type="button" className="btn btn-secondary" onClick={handleCancel}>
              Отменить
            </button>
          ) : (
            <button type="submit" className="btn btn-primary" disabled={connectingCatalog}>
              <Download size={16} />
              <span>Загрузить</span>
            </button>
          )}
        </form>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <button
            type="button"
            className="btn btn-ghost"
            style={{
              minHeight: 34,
              padding: '6px 10px',
              fontSize: 12,
              whiteSpace: 'normal',
              textAlign: 'left',
              flexShrink: 1,
            }}
            disabled={downloading || connectingCatalog || !urlInput.trim()}
            onClick={() => void handleConnectAsIndexJson()}
          >
            {connectingCatalog ? (
              <Loader2 size={13} className="animate-spin" style={{ flexShrink: 0 }} />
            ) : (
              <BookOpen size={13} style={{ flexShrink: 0 }} />
            )}
            <span>Это ссылка на index.json? Подключить как каталог</span>
          </button>
        </div>

        {transformHint && (
          <div style={{ fontSize: 12, color: 'var(--srs-review)' }}>{transformHint}</div>
        )}

        {downloading && progress && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ height: 6, borderRadius: 999, backgroundColor: 'var(--bg-surface-subtle)', overflow: 'hidden' }}>
              <div
                style={{
                  height: '100%',
                  width: `${progress.percent ?? 25}%`,
                  backgroundColor: 'var(--accent)',
                  transition: 'width 160ms ease',
                }}
              />
            </div>
            <div className="tnum" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {progress.totalBytes
                ? `${progress.percent ?? 0}% · ${formatFileSizeShort(progress.loadedBytes)} из ${formatFileSizeShort(progress.totalBytes)}`
                : `Скачано: ${formatFileSizeShort(progress.loadedBytes) || 'ожидание ответа…'}`}
            </div>
          </div>
        )}

        {confirmLargeBytes && (
          <div
            role="status"
            style={{
              padding: 12,
              borderRadius: 10,
              backgroundColor: 'var(--srs-learning-soft)',
              color: 'var(--srs-learning)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                Файл весит <strong>{formatFileSizeShort(confirmLargeBytes)}</strong> (больше 100 МБ). На iPhone Safari и при выгрузке медиа в GitHub большие архивы могут расходовать много памяти и места.
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ minHeight: 36, fontSize: 13 }}
                onClick={() => void handleLoadUrl(true)}
              >
                Всё равно загрузить
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ minHeight: 36, fontSize: 13 }}
                onClick={() => setConfirmLargeBytes(null)}
              >
                Отмена
              </button>
            </div>
          </div>
        )}

        {lfsFallbackUrl && (
          <div
            role="status"
            style={{
              padding: 12,
              borderRadius: 10,
              backgroundColor: 'var(--srs-learning-soft)',
              color: 'var(--srs-learning)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                Файл хранится в <strong>Git LFS</strong> (получен текстовый указатель вместо архива). Скачайте его напрямую в браузере и откройте с устройства.
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <a
                href={lfsFallbackUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary"
                style={{ minHeight: 36, fontSize: 13, textDecoration: 'none' }}
              >
                <ExternalLink size={14} />
                <span>Открыть ссылку для ручного скачивания</span>
              </a>
              <button
                type="button"
                className="btn btn-primary"
                style={{ minHeight: 36, fontSize: 13 }}
                onClick={onPickLocalFile}
              >
                <FolderOpen size={14} />
                <span>Выбрать скачанный .apkg</span>
              </button>
            </div>
          </div>
        )}

        {urlError && (
          <div
            role="alert"
            style={{
              padding: 12,
              borderRadius: 10,
              backgroundColor: 'var(--rate-again-soft)',
              color: 'var(--rate-again)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              fontSize: 13,
            }}
          >
            <span>{urlError}</span>
            {errorFallbackUrl && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <a
                  href={errorFallbackUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secondary"
                  style={{ minHeight: 36, fontSize: 13, textDecoration: 'none' }}
                >
                  <ExternalLink size={14} />
                  <span>Открыть ссылку для ручного скачивания</span>
                </a>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ minHeight: 36, fontSize: 13 }}
                  onClick={onPickLocalFile}
                >
                  <FolderOpen size={14} />
                  <span>Выбрать скачанный .apkg</span>
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Card 2: AnkiWeb Search Shortcut */}
      <section className="surface-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Search size={18} style={{ color: 'var(--accent)' }} />
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Поиск на AnkiWeb</h2>
        </div>

        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
          Откроет официальный каталог AnkiWeb в новой вкладке без проксирования.
        </p>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <input
            type="search"
            className="field-input"
            style={{ flex: '1 1 240px', minWidth: 0 }}
            placeholder="Тема колоды на AnkiWeb…"
            aria-label="Запрос для поиска на AnkiWeb"
            value={ankiQuery}
            onChange={(e) => setAnkiQuery(e.target.value)}
          />
          <a
            href={ankiWebHref}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary"
            style={{ textDecoration: 'none' }}
          >
            <ExternalLink size={15} />
            <span>Искать на AnkiWeb</span>
          </a>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {ANKIWEB_CHIPS.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => setAnkiQuery(chip)}
              style={{
                minHeight: 32,
                padding: '4px 12px',
                borderRadius: 999,
                border: '1px solid var(--border-subtle)',
                backgroundColor: ankiQuery === chip ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                color: ankiQuery === chip ? 'var(--accent)' : 'var(--text-secondary)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {chip}
            </button>
          ))}
        </div>

        <div
          style={{
            padding: '12px 14px',
            borderRadius: 12,
            backgroundColor: 'var(--bg-canvas)',
            border: '1px solid var(--border-subtle)',
            fontSize: 13,
            lineHeight: 1.55,
            color: 'var(--text-secondary)',
          }}
        >
          <strong>Как добавить колоду:</strong>
          <br />
          1. Скачай <code>.apkg</code> на сайте AnkiWeb.
          <br />
          2. Нажми кнопку ниже и выбери файл из «Файлов» / «Загрузок».
        </div>

        <button
          type="button"
          className="btn btn-primary"
          style={{ width: '100%', minHeight: 50, fontSize: 15 }}
          onClick={onPickLocalFile}
        >
          <FolderOpen size={18} />
          <span>Выбрать скачанный .apkg</span>
        </button>
      </section>
    </div>
  );
};
