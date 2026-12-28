import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileArchive,
  FolderOpen,
  Loader2,
  Search,
  Star,
  X,
} from 'lucide-react';
import {
  formatFileSizeShort,
  formatRateLimitCountdown,
} from '../core';
import {
  GitHubRateLimitError,
  downloadApkgFromUrl,
  inspectRepositoryFiles,
  searchGitHubRepositories,
  type ApkgDownloadProgress,
  type GitHubRepoItem,
  type GitHubSearchSort,
  type RepoInspectionResult,
} from '../services/externalCatalog';

interface LibraryGitHubSearchProps {
  onApkgReady: (file: File) => void;
  onPickLocalFile: () => void;
  onAddCatalogUrl: (url: string) => Promise<void>;
  onSwitchToUrlTab: () => void;
}

const QUICK_QUERIES = ['english', 'oxford', 'russian', 'vocabulary', 'cloze', 'spanish', 'japanese'];

function formatUpdatedDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('ru-RU', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

interface DownloadState {
  url: string;
  label: string;
  progress: ApkgDownloadProgress;
  confirmLargeBytes?: number;
  lfsFallbackUrl?: string;
  errorMessage?: string;
  errorFallbackUrl?: string;
}

export const LibraryGitHubSearch: React.FC<LibraryGitHubSearchProps> = ({
  onApkgReady,
  onPickLocalFile,
  onAddCatalogUrl,
  onSwitchToUrlTab,
}) => {
  const [query, setQuery] = useState('english');
  const [includeAnkiHint, setIncludeAnkiHint] = useState(true);
  const [sort, setSort] = useState<GitHubSearchSort>('stars');
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [fromCache, setFromCache] = useState(false);
  const [results, setResults] = useState<GitHubRepoItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [rateLimitResetAt, setRateLimitResetAt] = useState<number | null>(null);
  const [remainingQuota, setRemainingQuota] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Lazy per-repo file tree cache in component state
  const [expandedRepoIds, setExpandedRepoIds] = useState<Set<number>>(() => new Set());
  const [inspectingRepoId, setInspectingRepoId] = useState<number | null>(null);
  const [inspections, setInspections] = useState<Record<number, RepoInspectionResult>>({});
  const [inspectErrors, setInspectErrors] = useState<Record<number, string>>({});

  // Download state
  const [downloadState, setDownloadState] = useState<DownloadState | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Живой обратный отсчёт при исчерпании лимита GitHub API
  useEffect(() => {
    if (!rateLimitResetAt) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      if (now >= rateLimitResetAt) {
        setRateLimitResetAt(null);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [rateLimitResetAt]);

  const runSearch = async (overrideQuery?: string, overrideSort?: GitHubSearchSort, forceRefresh = false) => {
    const q = (overrideQuery ?? query).trim();
    const s = overrideSort ?? sort;
    if (!q && !includeAnkiHint) return;
    setLoading(true);
    setError(null);
    setHasSearched(true);
    try {
      const res = await searchGitHubRepositories({
        query: q,
        includeAnkiHint,
        sort: s,
        forceRefresh,
      });
      setResults(res.items);
      setFromCache(res.fromCache);
      if (res.rateLimit.remaining !== null) {
        setRemainingQuota(res.rateLimit.remaining);
      }
      setRateLimitResetAt(null);
    } catch (err) {
      if (err instanceof GitHubRateLimitError) {
        setRateLimitResetAt(err.resetAtMs);
        setRemainingQuota(0);
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Не удалось выполнить поиск на GitHub.');
      }
    } finally {
      setLoading(false);
    }
  };

  const toggleInspectRepo = async (repo: GitHubRepoItem) => {
    const isOpen = expandedRepoIds.has(repo.id);
    if (isOpen) {
      setExpandedRepoIds((prev) => {
        const next = new Set(prev);
        next.delete(repo.id);
        return next;
      });
      return;
    }

    setExpandedRepoIds((prev) => {
      const next = new Set(prev);
      next.add(repo.id);
      return next;
    });

    if (inspections[repo.id]) return;

    setInspectingRepoId(repo.id);
    setInspectErrors((prev) => {
      const next = { ...prev };
      delete next[repo.id];
      return next;
    });
    try {
      const res = await inspectRepositoryFiles({
        owner: repo.owner,
        repo: repo.name,
        defaultBranch: repo.defaultBranch,
      });
      setInspections((prev) => ({ ...prev, [repo.id]: res }));
      if (res.rateLimit.remaining !== null) {
        setRemainingQuota(res.rateLimit.remaining);
      }
    } catch (err) {
      if (err instanceof GitHubRateLimitError) {
        setRateLimitResetAt(err.resetAtMs);
        setRemainingQuota(0);
      }
      setInspectErrors((prev) => ({
        ...prev,
        [repo.id]: err instanceof Error ? err.message : 'Не удалось получить список файлов.',
      }));
    } finally {
      setInspectingRepoId(null);
    }
  };

  const startDownload = async (url: string, label: string, allowLarge = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setDownloadState({
      url,
      label,
      progress: { loadedBytes: 0, totalBytes: null, percent: null },
    });

    const outcome = await downloadApkgFromUrl({
      url,
      preferredFilename: label.toLowerCase().endsWith('.apkg') ? label.split('/').pop() : undefined,
      allowLarge,
      signal: controller.signal,
      onProgress: (progress) => {
        setDownloadState((prev) => (prev && prev.url === url ? { ...prev, progress } : prev));
      },
    });

    if (outcome.kind === 'cancelled') {
      setDownloadState(null);
      return;
    }
    if (outcome.kind === 'confirm_large') {
      setDownloadState({
        url,
        label,
        progress: { loadedBytes: 0, totalBytes: outcome.sizeBytes, percent: 0 },
        confirmLargeBytes: outcome.sizeBytes,
      });
      return;
    }
    if (outcome.kind === 'lfs_pointer') {
      setDownloadState({
        url,
        label,
        progress: { loadedBytes: 0, totalBytes: null, percent: null },
        lfsFallbackUrl: outcome.fallbackOpenUrl,
      });
      return;
    }
    if (outcome.kind === 'error') {
      setDownloadState({
        url,
        label,
        progress: { loadedBytes: 0, totalBytes: null, percent: null },
        errorMessage: outcome.message,
        errorFallbackUrl: outcome.fallbackOpenUrl ?? url,
      });
      return;
    }

    setDownloadState(null);
    onApkgReady(outcome.file);
  };

  const cancelDownload = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setDownloadState(null);
  };

  const activeDownloadBusy =
    Boolean(downloadState) &&
    !downloadState?.confirmLargeBytes &&
    !downloadState?.lfsFallbackUrl &&
    !downloadState?.errorMessage;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Search Form Card */}
      <section className="surface-card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch();
          }}
          style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}
        >
          <div style={{ position: 'relative', flex: '1 1 240px', minWidth: 0 }}>
            <Search
              size={17}
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: 14,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="search"
              className="field-input"
              style={{ paddingLeft: 42, paddingRight: query ? 40 : 14 }}
              placeholder="Например: english, oxford, russian…"
              aria-label="Поиск открытых репозиториев GitHub"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="icon-btn"
                style={{ position: 'absolute', right: 2, top: '50%', transform: 'translateY(-50%)', width: 38, height: 38 }}
                aria-label="Очистить запрос"
                onClick={() => setQuery('')}
              >
                <X size={16} />
              </button>
            )}
          </div>

          <select
            className="field-select"
            aria-label="Сортировка репозиториев"
            style={{ width: 'auto', minWidth: 168 }}
            value={sort}
            onChange={(e) => {
              const next = e.target.value as GitHubSearchSort;
              setSort(next);
              if (hasSearched) void runSearch(query, next);
            }}
          >
            <option value="stars">По звёздам</option>
            <option value="updated">По дате обновления</option>
          </select>

          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
            <span>Найти</span>
          </button>
        </form>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', color: 'var(--text-secondary)' }}>
            <input
              type="checkbox"
              style={{ width: 17, height: 17, accentColor: 'var(--accent)' }}
              checked={includeAnkiHint}
              onChange={(e) => setIncludeAnkiHint(e.target.checked)}
            />
            <span>Уточнять по теме Anki</span>
          </label>

          {remainingQuota !== null && !rateLimitResetAt && (
            <span className="tnum" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Осталось запросов GitHub API: {remainingQuota}
              {fromCache ? ' · из кэша' : ''}
            </span>
          )}
        </div>

        {/* Quick Chips */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {QUICK_QUERIES.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => {
                setQuery(chip);
                void runSearch(chip, sort);
              }}
              style={{
                minHeight: 32,
                padding: '4px 12px',
                borderRadius: 999,
                border: '1px solid var(--border-subtle)',
                backgroundColor: query.toLowerCase() === chip ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                color: query.toLowerCase() === chip ? 'var(--accent)' : 'var(--text-secondary)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {chip}
            </button>
          ))}
        </div>

        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.45 }}>
          Поиск идёт напрямую по открытому GitHub API без токена. Ваш Fine-grained PAT никогда не отправляется на сторонние запросы.
        </p>
      </section>

      {/* Active Download Banner */}
      {downloadState && (
        <div
          className="surface-card animate-in"
          role="status"
          style={{
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            borderColor:
              downloadState.errorMessage || downloadState.lfsFallbackUrl
                ? 'var(--srs-learning)'
                : 'var(--accent)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {downloadState.label}
            </div>
            {activeDownloadBusy && (
              <button type="button" className="btn btn-ghost" style={{ minHeight: 32, padding: '4px 10px', fontSize: 12 }} onClick={cancelDownload}>
                Отменить
              </button>
            )}
          </div>

          {activeDownloadBusy && (
            <>
              <div style={{ height: 6, borderRadius: 999, backgroundColor: 'var(--bg-surface-subtle)', overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${downloadState.progress.percent ?? 25}%`,
                    backgroundColor: 'var(--accent)',
                    transition: 'width 160ms ease',
                  }}
                />
              </div>
              <div className="tnum" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {downloadState.progress.totalBytes
                  ? `${downloadState.progress.percent ?? 0}% · ${formatFileSizeShort(downloadState.progress.loadedBytes)} из ${formatFileSizeShort(downloadState.progress.totalBytes)}`
                  : `Скачано: ${formatFileSizeShort(downloadState.progress.loadedBytes) || 'подготовка…'}`}
              </div>
            </>
          )}

          {downloadState.confirmLargeBytes && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 13, color: 'var(--srs-learning)', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  Файл крупный ({formatFileSizeShort(downloadState.confirmLargeBytes)}). На iPhone Safari и для синхронизации с GitHub загрузка может занять много памяти. Продолжить?
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ minHeight: 36, fontSize: 13 }}
                  onClick={() => void startDownload(downloadState.url, downloadState.label, true)}
                >
                  Продолжить загрузку
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ minHeight: 36, fontSize: 13 }}
                  onClick={() => setDownloadState(null)}
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          {downloadState.lfsFallbackUrl && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 13, color: 'var(--srs-learning)', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  Этот файл хранится в <strong>Git LFS</strong>, поэтому по прямой raw-ссылке отдаётся текстовый указатель, а не архив .apkg. Скачайте файл в браузере и откройте его локально.
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <a
                  href={downloadState.lfsFallbackUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secondary"
                  style={{ minHeight: 36, fontSize: 13, textDecoration: 'none' }}
                >
                  <ExternalLink size={14} />
                  <span>Скачать в браузере</span>
                </a>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ minHeight: 36, fontSize: 13 }}
                  onClick={() => {
                    setDownloadState(null);
                    onPickLocalFile();
                  }}
                >
                  <FolderOpen size={14} />
                  <span>Выбрать скачанный файл</span>
                </button>
              </div>
            </div>
          )}

          {downloadState.errorMessage && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 13, color: 'var(--rate-again)' }}>{downloadState.errorMessage}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {downloadState.errorFallbackUrl && (
                  <a
                    href={downloadState.errorFallbackUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secondary"
                    style={{ minHeight: 36, fontSize: 13, textDecoration: 'none' }}
                  >
                    <ExternalLink size={14} />
                    <span>Скачать вручную</span>
                  </a>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ minHeight: 36, fontSize: 13 }}
                  onClick={() => {
                    setDownloadState(null);
                    onPickLocalFile();
                  }}
                >
                  <FolderOpen size={14} />
                  <span>Выбрать .apkg</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Rate Limit / Error Banner */}
      {(error || rateLimitResetAt) && (
        <div
          role="alert"
          className="surface-card"
          style={{
            padding: 16,
            borderColor: rateLimitResetAt ? 'var(--srs-learning)' : 'var(--rate-again)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, color: rateLimitResetAt ? 'var(--srs-learning)' : 'var(--rate-again)' }}>
            <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>
              {rateLimitResetAt
                ? `Лимит публичных запросов GitHub API исчерпан. Повторная попытка будет доступна ${formatRateLimitCountdown(rateLimitResetAt, nowTick)}.`
                : error}
            </span>
          </div>
          {rateLimitResetAt && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button type="button" className="btn btn-secondary" style={{ minHeight: 36, fontSize: 13 }} onClick={onSwitchToUrlTab}>
                Открыть «По ссылке / AnkiWeb»
              </button>
            </div>
          )}
        </div>
      )}

      {/* Empty Prompt / Results */}
      {!hasSearched && !loading && (
        <div className="surface-card" style={{ padding: '32px 20px', textAlign: 'center' }}>
          <Search size={28} style={{ color: 'var(--text-muted)', display: 'block', margin: '0 auto 10px' }} />
          <div style={{ fontSize: 15, fontWeight: 600 }}>Найдите открытые репозитории с колодами</div>
          <p style={{ margin: '6px auto 0', maxWidth: 440, fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.5 }}>
            Введите тему или нажмите быстрый чипс выше. Файлы внутри репозитория проверяются только при нажатии «Показать колоды», чтобы экономить лимит GitHub API.
          </p>
        </div>
      )}

      {hasSearched && !loading && results.length === 0 && !error && (
        <div className="surface-card" style={{ padding: '32px 20px', textAlign: 'center' }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>Репозитории не найдены</div>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-muted)' }}>
            Попробуйте более общий запрос или снимите флажок «Уточнять по теме Anki».
          </p>
        </div>
      )}

      {/* Repo Cards */}
      {results.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {results.map((repo) => {
            const expanded = expandedRepoIds.has(repo.id);
            const inspecting = inspectingRepoId === repo.id;
            const inspection = inspections[repo.id];
            const inspectErr = inspectErrors[repo.id];

            return (
              <article
                key={repo.id}
                className="surface-card"
                style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                    <a
                      href={repo.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 15,
                        fontWeight: 700,
                        color: 'var(--text-primary)',
                        textDecoration: 'none',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      <span>{repo.fullName}</span>
                      <ExternalLink size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                    </a>
                    {repo.description && (
                      <p style={{ margin: '4px 0 0', fontSize: 13, lineHeight: 1.45, color: 'var(--text-secondary)' }}>
                        {repo.description}
                      </p>
                    )}
                    <div
                      className="tnum"
                      style={{
                        marginTop: 8,
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 10,
                        fontSize: 12,
                        color: 'var(--text-muted)',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Star size={13} />
                        {repo.stars.toLocaleString('ru-RU')}
                      </span>
                      <span>Обновлён {formatUpdatedDate(repo.updatedAt)}</span>
                      <span>ветка: {repo.defaultBranch}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    className={expanded ? 'btn btn-secondary' : 'btn btn-primary'}
                    style={{ minHeight: 38, padding: '6px 14px', fontSize: 13 }}
                    onClick={() => void toggleInspectRepo(repo)}
                  >
                    {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    <span>{expanded ? 'Скрыть файлы' : 'Показать колоды'}</span>
                  </button>
                </div>

                {expanded && (
                  <div
                    style={{
                      borderTop: '1px solid var(--border-subtle)',
                      paddingTop: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    {inspecting && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-muted)' }}>
                        <Loader2 size={15} className="animate-spin" />
                        <span>Проверка дерева файлов и релизов…</span>
                      </div>
                    )}

                    {inspectErr && (
                      <div role="alert" style={{ fontSize: 13, color: 'var(--rate-again)' }}>
                        {inspectErr}
                      </div>
                    )}

                    {inspection && (
                      <>
                        {inspection.apkgFiles.length === 0 &&
                          inspection.indexJsonFiles.length === 0 &&
                          inspection.releaseAssets.length === 0 && (
                            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                              Файлов <code>.apkg</code> или совместимых <code>index.json</code> не найдено.
                              {inspection.usedContentsFallback && ' (Проверен только корневой каталог репозитория.)'}
                            </div>
                          )}

                        {/* .apkg files in repo tree */}
                        {inspection.apkgFiles.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                              Файлы .apkg ({inspection.apkgFiles.length})
                            </div>
                            {inspection.apkgFiles.map((file) => (
                              <div
                                key={file.path}
                                style={{
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '8px 12px',
                                  borderRadius: 10,
                                  backgroundColor: 'var(--bg-canvas)',
                                  border: '1px solid var(--border-subtle)',
                                }}
                              >
                                <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 200px' }}>
                                  <FileArchive size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                                  <div style={{ minWidth: 0 }}>
                                    <div
                                      className="mono"
                                      style={{ fontSize: 12, color: 'var(--text-primary)', overflowWrap: 'anywhere' }}
                                    >
                                      {file.path}
                                    </div>
                                    {file.size !== null && (
                                      <div className="tnum" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                        {formatFileSizeShort(file.size)}
                                      </div>
                                    )}
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  className="btn btn-primary"
                                  style={{ minHeight: 34, padding: '6px 12px', fontSize: 12 }}
                                  disabled={activeDownloadBusy}
                                  onClick={() => void startDownload(file.rawUrl, file.path)}
                                >
                                  <Download size={14} />
                                  <span>Скачать и импортировать</span>
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Release .apkg assets */}
                        {inspection.releaseAssets.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                              Ассеты последнего релиза ({inspection.releaseAssets[0].releaseTag})
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                              Браузер может блокировать прямое скачивание GitHub Releases из-за CORS — в этом случае откройте ссылку и выберите файл вручную.
                            </div>
                            {inspection.releaseAssets.map((asset) => (
                              <div
                                key={asset.downloadUrl}
                                style={{
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '8px 12px',
                                  borderRadius: 10,
                                  backgroundColor: 'var(--bg-canvas)',
                                  border: '1px solid var(--border-subtle)',
                                }}
                              >
                                <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                                  <div className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                                    {asset.name}
                                  </div>
                                  <div className="tnum" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                    {formatFileSizeShort(asset.size)}
                                  </div>
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                  <a
                                    href={asset.downloadUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="btn btn-secondary"
                                    style={{ minHeight: 34, padding: '6px 10px', fontSize: 12, textDecoration: 'none' }}
                                  >
                                    <ExternalLink size={13} />
                                    <span>Скачать</span>
                                  </a>
                                  <button
                                    type="button"
                                    className="btn btn-primary"
                                    style={{ minHeight: 34, padding: '6px 10px', fontSize: 12 }}
                                    disabled={activeDownloadBusy}
                                    onClick={() => void startDownload(asset.downloadUrl, asset.name)}
                                  >
                                    <Download size={13} />
                                    <span>Попробовать импорт</span>
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* index.json library catalogs */}
                        {inspection.indexJsonFiles.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                              Найденные каталоги index.json ({inspection.indexJsonFiles.length})
                            </div>
                            {inspection.indexJsonFiles.map((idxFile) => (
                              <div
                                key={idxFile.path}
                                style={{
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '8px 12px',
                                  borderRadius: 10,
                                  backgroundColor: 'var(--bg-canvas)',
                                  border: '1px solid var(--border-subtle)',
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 200px' }}>
                                  <BookOpen size={15} style={{ color: 'var(--srs-review)', flexShrink: 0 }} />
                                  <span className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                                    {idxFile.path}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  className="btn btn-secondary"
                                  style={{ minHeight: 34, padding: '6px 12px', fontSize: 12 }}
                                  onClick={() => {
                                    void onAddCatalogUrl(idxFile.rawUrl).catch((err) => {
                                      setInspectErrors((prev) => ({
                                        ...prev,
                                        [repo.id]:
                                          err instanceof Error
                                            ? `Не удалось подключить ${idxFile.path}: ${err.message}`
                                            : `Не удалось подключить ${idxFile.path}.`,
                                      }));
                                    });
                                  }}
                                >
                                  Подключить каталог
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {inspection.usedContentsFallback && (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            Дерево репозитория было усечено — показаны файлы из корневой папки (fallback <code>/contents/</code>).
                          </div>
                        )}
                        {inspection.fromCache && (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            Список файлов загружен из локального кэша.
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
