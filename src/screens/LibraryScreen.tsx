import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  RefreshCw,
  Search,
  Volume2,
  X,
} from 'lucide-react';
import {
  compareVersions,
  DEFAULT_LIBRARY_URL,
  validateLibraryUrl,
  type Deck,
  type LibraryCatalogDeck,
  type LibraryDeckDocument,
  type LibraryInstallMode,
} from '../core';
import { ApkgImportSection } from '../components/ApkgImportSection';
import { CardRichHtml } from '../components/CardRichHtml';
import { LibraryGitHubSearch } from '../components/LibraryGitHubSearch';
import { LibraryUrlAnkiWeb } from '../components/LibraryUrlAnkiWeb';
import type { AppRoute } from '../hooks/useHashRoute';
import {
  downloadLibraryMedia,
  fetchAllLibraryCatalogs,
  fetchLibraryCatalog,
  fetchLibraryDeck,
  type LoadedLibraryCatalog,
} from '../services/libraryService';
import { useApp } from '../state/AppContext';
import { useMediaUpload } from '../state/MediaUploadContext';

type LibraryTab = 'catalog' | 'github' | 'url';

interface LibraryScreenProps {
  onNavigate: (next: AppRoute) => void;
}

interface CatalogDeckRow {
  libraryUrl: string;
  libraryId: string;
  libraryTitle: string;
  deck: LibraryCatalogDeck;
}

export const LibraryScreen: React.FC<LibraryScreenProps> = ({ onNavigate }) => {
  const {
    meta,
    syncConfig,
    installLibraryDeck,
    applyLibrarySubscriptionUpdate,
    updateSettings,
    showToast,
  } = useApp();
  const { refreshQueue, startUpload } = useMediaUpload();

  const [activeTab, setActiveTab] = useState<LibraryTab>('catalog');
  const [externalApkg, setExternalApkg] = useState<{ file: File; token: number } | null>(null);
  const [filePickToken, setFilePickToken] = useState(0);
  const [showImportWizard, setShowImportWizard] = useState(false);
  const importSectionRef = React.useRef<HTMLDivElement | null>(null);

  const customUrls = meta?.settings.customLibraryUrls ?? [];
  const customUrlsKey = customUrls.join('|');

  const [catalogs, setCatalogs] = useState<LoadedLibraryCatalog[]>([]);
  const [loadErrors, setLoadErrors] = useState<Array<{ url: string; message: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  // Preview dialog state
  const [previewTarget, setPreviewTarget] = useState<CatalogDeckRow | null>(null);
  const [previewDoc, setPreviewDoc] = useState<LibraryDeckDocument | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [installingMode, setInstallingMode] = useState<LibraryInstallMode | null>(null);
  const [mediaProgress, setMediaProgress] = useState<string | null>(null);

  // Subscription update state
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updatingDeckId, setUpdatingDeckId] = useState<string | null>(null);
  const [availableUpdates, setAvailableUpdates] = useState<
    Record<string, { version: string; deckUrl: string; libraryUrl: string }>
  >({});

  const loadCatalogs = useCallback(async () => {
    setLoading(true);
    const { loaded, errors } = await fetchAllLibraryCatalogs(customUrls);
    setCatalogs(loaded);
    setLoadErrors(errors);
    setLoading(false);
  }, [customUrlsKey]);

  const handleApkgReady = useCallback((file: File) => {
    setShowImportWizard(true);
    setExternalApkg({ file, token: Date.now() });
    window.setTimeout(() => {
      importSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  }, []);

  const handlePickLocalApkg = useCallback(() => {
    setShowImportWizard(true);
    setFilePickToken((t) => t + 1);
  }, []);

  const handleAddExternalCatalogUrl = useCallback(
    async (rawUrl: string) => {
      const check = validateLibraryUrl(rawUrl);
      if (!check.ok) {
        throw new Error(check.error);
      }
      // Проверяем, что по адресу действительно валидный каталог schemaVersion: 1
      const parsed = await fetchLibraryCatalog(check.url);
      const existing = meta?.settings.customLibraryUrls ?? [];
      if (check.url !== DEFAULT_LIBRARY_URL && !existing.includes(check.url)) {
        await updateSettings({ customLibraryUrls: [...existing, check.url] });
      }
      showToast(`Подключён каталог «${parsed.title}» (${parsed.decks.length} кол.)`);
      setActiveTab('catalog');
    },
    [meta?.settings.customLibraryUrls, updateSettings, showToast],
  );

  useEffect(() => {
    void loadCatalogs();
  }, [loadCatalogs]);

  const rows = useMemo<CatalogDeckRow[]>(() => {
    const out: CatalogDeckRow[] = [];
    for (const item of catalogs) {
      for (const d of item.catalog.decks) {
        out.push({
          libraryUrl: item.url,
          libraryId: item.catalog.libraryId,
          libraryTitle: item.catalog.title,
          deck: d,
        });
      }
    }
    return out;
  }, [catalogs]);

  const subscribedDecks = useMemo<Deck[]>(
    () => (meta?.decks ?? []).filter((d) => Boolean(d.source)),
    [meta?.decks],
  );

  const findSubscription = useCallback(
    (libraryId: string, remoteDeckId: string) =>
      subscribedDecks.find(
        (d) => d.source?.libraryId === libraryId && d.source?.remoteDeckId === remoteDeckId,
      ),
    [subscribedDecks],
  );

  const query = search.trim().toLowerCase();
  const filteredRows = useMemo(() => {
    if (!query) return rows;
    return rows.filter(
      (r) =>
        r.deck.title.toLowerCase().includes(query) ||
        r.deck.description.toLowerCase().includes(query) ||
        (r.deck.tags ?? []).some((t) => t.toLowerCase().includes(query)),
    );
  }, [rows, query]);

  const openPreview = async (row: CatalogDeckRow) => {
    setPreviewTarget(row);
    setPreviewDoc(null);
    setPreviewError(null);
    setMediaProgress(null);
    setPreviewLoading(true);
    try {
      const doc = await fetchLibraryDeck(row.libraryUrl, row.deck.deckUrl);
      setPreviewDoc(doc);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Не удалось загрузить превью колоды.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const closePreview = () => {
    if (installingMode) return;
    setPreviewTarget(null);
    setPreviewDoc(null);
    setPreviewError(null);
    setMediaProgress(null);
  };

  const handleInstall = async (mode: LibraryInstallMode) => {
    if (!previewTarget || !previewDoc || installingMode) return;
    setInstallingMode(mode);
    setPreviewError(null);
    try {
      let mediaEntries = undefined;
      if (previewDoc.media && previewDoc.media.length > 0) {
        const enqueue = Boolean(syncConfig?.token);
        const mediaRes = await downloadLibraryMedia(
          previewTarget.libraryUrl,
          previewTarget.deck.deckUrl,
          previewDoc.media,
          enqueue,
          (done, total) => setMediaProgress(`Медиа: ${done}/${total}`),
        );
        mediaEntries = mediaRes.entries;
        if (enqueue && mediaRes.downloaded > 0) {
          await refreshQueue();
          void startUpload();
        }
      }

      const installed = await installLibraryDeck({
        doc: previewDoc,
        libraryUrl: previewTarget.libraryUrl,
        mode,
        mediaIndexEntries: mediaEntries,
      });
      setPreviewTarget(null);
      setPreviewDoc(null);
      setMediaProgress(null);
      if (installed) {
        onNavigate({ name: 'decks' });
      }
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Не удалось добавить колоду.');
    } finally {
      setInstallingMode(null);
    }
  };

  const handleCheckUpdates = async () => {
    if (subscribedDecks.length === 0) return;
    setCheckingUpdates(true);
    try {
      const { loaded } = await fetchAllLibraryCatalogs(
        Array.from(
          new Set([
            ...customUrls,
            ...subscribedDecks
              .map((d) => d.source?.libraryUrl)
              .filter((u): u is string => Boolean(u) && u !== DEFAULT_LIBRARY_URL),
          ]),
        ),
      );
      setCatalogs(loaded);

      const updates: Record<string, { version: string; deckUrl: string; libraryUrl: string }> = {};
      for (const localDeck of subscribedDecks) {
        const src = localDeck.source!;
        for (const cat of loaded) {
          if (cat.catalog.libraryId !== src.libraryId) continue;
          const match = cat.catalog.decks.find((cd) => cd.id === src.remoteDeckId);
          if (match && compareVersions(match.version, src.remoteVersion) > 0) {
            updates[localDeck.id] = {
              version: match.version,
              deckUrl: match.deckUrl,
              libraryUrl: cat.url,
            };
          }
        }
      }
      setAvailableUpdates(updates);
      const count = Object.keys(updates).length;
      showToast(
        count > 0
          ? `Найдены обновления для колод: ${count}`
          : 'Все подписанные колоды актуальны',
      );
    } catch {
      showToast('Не удалось проверить обновления');
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleUpdateSubscription = async (deck: Deck) => {
    const src = deck.source;
    if (!src) return;
    setUpdatingDeckId(deck.id);
    try {
      const known = availableUpdates[deck.id];
      let targetUrl = known?.deckUrl;
      let catalogUrl = known?.libraryUrl ?? src.libraryUrl;

      if (!targetUrl) {
        const catalogMatch = catalogs.find((c) => c.catalog.libraryId === src.libraryId);
        const deckMeta = catalogMatch?.catalog.decks.find((d) => d.id === src.remoteDeckId);
        if (catalogMatch && deckMeta) {
          catalogUrl = catalogMatch.url;
          targetUrl = deckMeta.deckUrl;
        }
      }
      if (!targetUrl) {
        throw new Error('Колода не найдена в подключённых каталогах.');
      }

      const doc = await fetchLibraryDeck(catalogUrl, targetUrl);
      let mediaEntries = undefined;
      if (doc.media && doc.media.length > 0) {
        const enqueue = Boolean(syncConfig?.token);
        const mediaRes = await downloadLibraryMedia(catalogUrl, targetUrl, doc.media, enqueue);
        mediaEntries = mediaRes.entries;
        if (enqueue && mediaRes.downloaded > 0) {
          await refreshQueue();
          void startUpload();
        }
      }

      await applyLibrarySubscriptionUpdate({
        deckId: deck.id,
        doc,
        mediaIndexEntries: mediaEntries,
      });

      setAvailableUpdates((prev) => {
        const next = { ...prev };
        delete next[deck.id];
        return next;
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Ошибка обновления подписки');
    } finally {
      setUpdatingDeckId(null);
    }
  };

  const previewNotes = previewDoc?.notes.slice(0, 5) ?? [];

  return (
    <div className="animate-in" style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 14,
        }}
      >
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: 'clamp(1.65rem, 2.5vw, 2.1rem)',
              fontWeight: 700,
              letterSpacing: '-0.025em',
              lineHeight: 1.15,
            }}
          >
            Библиотека
          </h1>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Публичные наборы карточек без токена и авторизации. Свои URL можно добавить в настройках.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {activeTab === 'catalog' && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void loadCatalogs()}
              disabled={loading}
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
              <span>Обновить каталог</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => onNavigate({ name: 'settings' })}
          >
            Источники
          </button>
        </div>
      </header>

      {/* Tabs Switcher */}
      <div
        role="tablist"
        aria-label="Разделы библиотеки"
        style={{
          display: 'inline-flex',
          gap: 3,
          padding: 4,
          borderRadius: 12,
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
          alignSelf: 'flex-start',
          maxWidth: '100%',
          overflowX: 'auto',
        }}
      >
        {(
          [
            { id: 'catalog', label: 'Каталог' },
            { id: 'github', label: 'Поиск GitHub' },
            { id: 'url', label: 'Ссылка / AnkiWeb' },
          ] as Array<{ id: LibraryTab; label: string }>
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              style={{
                minHeight: 38,
                padding: '6px 12px',
                borderRadius: 9,
                border: 'none',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: active ? 700 : 500,
                backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-secondary)',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Reused APKG Import Wizard (always mounted when triggered so file picker works seamlessly) */}
      <div
        ref={importSectionRef}
        style={{ display: showImportWizard ? 'block' : 'none' }}
      >
        <ApkgImportSection
          onNavigate={onNavigate}
          externalFile={externalApkg}
          fileInputTriggerToken={filePickToken}
          onClearExternalFile={() => setExternalApkg(null)}
        />
      </div>

      {activeTab === 'github' && (
        <LibraryGitHubSearch
          onApkgReady={handleApkgReady}
          onPickLocalFile={handlePickLocalApkg}
          onAddCatalogUrl={handleAddExternalCatalogUrl}
          onSwitchToUrlTab={() => setActiveTab('url')}
        />
      )}

      {activeTab === 'url' && (
        <LibraryUrlAnkiWeb
          onApkgReady={handleApkgReady}
          onPickLocalFile={handlePickLocalApkg}
          onAddCatalogUrl={handleAddExternalCatalogUrl}
        />
      )}

      {activeTab === 'catalog' && (
        <>
          {/* Active Subscriptions */}
      {subscribedDecks.length > 0 && (
        <section className="surface-card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
              Мои подписки ({subscribedDecks.length})
            </h2>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ minHeight: 36, padding: '6px 12px', fontSize: 13 }}
              disabled={checkingUpdates}
              onClick={() => void handleCheckUpdates()}
            >
              <RefreshCw size={14} className={checkingUpdates ? 'animate-spin' : undefined} />
              <span>{checkingUpdates ? 'Проверка…' : 'Проверить обновления'}</span>
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {subscribedDecks.map((d) => {
              const upd = availableUpdates[d.id];
              const isUpdating = updatingDeckId === d.id;
              return (
                <div
                  key={d.id}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 10,
                    backgroundColor: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {d.name}
                    </div>
                    <div className="tnum" style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                      Установлена v{d.source?.remoteVersion}
                      {upd ? ` · доступна v${upd.version}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button
                      type="button"
                      className={upd ? 'btn btn-primary' : 'btn btn-secondary'}
                      style={{ minHeight: 34, padding: '6px 12px', fontSize: 12 }}
                      disabled={isUpdating}
                      onClick={() => void handleUpdateSubscription(d)}
                    >
                      <Download size={14} />
                      <span>
                        {isUpdating
                          ? 'Обновление…'
                          : upd
                            ? `Обновить до v${upd.version}`
                            : 'Синхронизировать'}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)' }}>
            При обновлении подписки правятся только тексты карточек и добавляются новые. История повторений и расписание сохраняются.
          </p>
        </section>
      )}

      {/* Search */}
      <div style={{ position: 'relative', maxWidth: 460 }}>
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
          style={{ paddingLeft: 42, paddingRight: search ? 40 : 14 }}
          placeholder="Поиск по каталогу и тегам…"
          aria-label="Поиск по каталогу библиотеки"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {search && (
          <button
            type="button"
            className="icon-btn"
            style={{ position: 'absolute', right: 2, top: '50%', transform: 'translateY(-50%)', width: 38, height: 38 }}
            aria-label="Очистить поиск"
            onClick={() => setSearch('')}
          >
            <X size={16} />
          </button>
        )}
      </div>

      {loadErrors.length > 0 && (
        <div
          role="alert"
          className="surface-card"
          style={{
            padding: 14,
            fontSize: 13,
            color: 'var(--rate-again)',
            borderColor: 'var(--rate-again)',
          }}
        >
          {loadErrors.map((e) => (
            <div key={e.url}>
              Не удалось загрузить <code>{e.url}</code>: {e.message}
            </div>
          ))}
        </div>
      )}

      {/* Catalog Grid */}
      {loading ? (
        <div className="surface-card" style={{ padding: 36, textAlign: 'center', fontSize: 14, color: 'var(--text-muted)' }}>
          Загрузка каталога…
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="surface-card" style={{ padding: 36, textAlign: 'center' }}>
          <BookOpen size={30} style={{ color: 'var(--text-muted)', marginBottom: 8 }} />
          <div style={{ fontSize: 15, fontWeight: 600 }}>
            {query ? 'Ничего не найдено' : 'Каталог пуст'}
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
            {query ? 'Попробуйте другой запрос.' : 'Добавьте публичный URL index.json в настройках.'}
          </div>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
            gap: 14,
          }}
        >
          {filteredRows.map((row) => {
            const sub = findSubscription(row.libraryId, row.deck.id);
            const hasUpdate = sub && compareVersions(row.deck.version, sub.source!.remoteVersion) > 0;
            return (
              <article
                key={`${row.libraryUrl}::${row.deck.id}`}
                className="surface-card"
                style={{
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 14,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                    <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
                      {row.deck.title}
                    </h3>
                    <span className="tnum" style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>
                      v{row.deck.version}
                    </span>
                  </div>
                  <p
                    style={{
                      margin: '6px 0 0',
                      fontSize: 13,
                      lineHeight: 1.5,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {row.deck.description}
                  </p>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div
                    className="tnum"
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 12,
                      color: 'var(--text-muted)',
                    }}
                  >
                    <span>{row.deck.cardCount} карт.</span>
                    {row.deck.language && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{row.deck.language}</span>
                      </>
                    )}
                    {row.deck.hasAudio && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Volume2 size={13} />
                          Аудио
                        </span>
                      </>
                    )}
                  </div>

                  {row.deck.tags && row.deck.tags.length > 0 && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {row.deck.tags.map((t) => `#${t}`).join(' · ')}
                    </div>
                  )}

                  {sub ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 12,
                          fontWeight: 600,
                          color: hasUpdate ? 'var(--srs-learning)' : 'var(--srs-review)',
                        }}
                      >
                        <Check size={14} />
                        {hasUpdate ? `Есть v${row.deck.version}` : 'Подписка активна'}
                      </span>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ marginLeft: 'auto', minHeight: 36, padding: '6px 12px', fontSize: 13 }}
                        onClick={() => void openPreview(row)}
                      >
                        Открыть
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ width: '100%' }}
                      onClick={() => void openPreview(row)}
                    >
                      Предпросмотр и добавление
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Preview Modal */}
      {previewTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="library-preview-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            backgroundColor: 'rgba(0,0,0,0.52)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={closePreview}
        >
          <div
            className="surface-card animate-in"
            style={{
              width: '100%',
              maxWidth: 620,
              maxHeight: '88dvh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: 'var(--shadow-float)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 12,
                padding: '20px 20px 14px',
                borderBottom: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ minWidth: 0 }}>
                <h2 id="library-preview-title" style={{ margin: 0, fontSize: 19, fontWeight: 700 }}>
                  {previewTarget.deck.title}
                </h2>
                <div
                  className="tnum"
                  style={{
                    marginTop: 4,
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 8,
                    fontSize: 12,
                    color: 'var(--text-muted)',
                  }}
                >
                  <span>Версия {previewTarget.deck.version}</span>
                  <span>·</span>
                  <span>{previewTarget.deck.cardCount} карт.</span>
                  <span>·</span>
                  <span>{previewTarget.deck.hasAudio ? 'С аудио' : 'Без аудио'}</span>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="Закрыть предпросмотр"
                onClick={closePreview}
                disabled={Boolean(installingMode)}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
              <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
                {previewTarget.deck.description}
              </p>

              {previewLoading && (
                <div style={{ padding: 24, textAlign: 'center', fontSize: 13, color: 'var(--text-muted)' }}>
                  Загрузка карточек для предпросмотра…
                </div>
              )}

              {previewError && (
                <div role="alert" style={{ fontSize: 13, color: 'var(--rate-again)' }}>
                  {previewError}
                </div>
              )}

              {previewDoc && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>
                    Примеры карточек ({previewNotes.length} из {previewDoc.notes.length})
                  </div>
                  {previewNotes.map((note) => {
                    const frontRaw = note.fields.Front ?? note.fields.Text ?? '';
                    const backRaw = note.fields.Back ?? note.fields.Extra ?? '';
                    return (
                      <div
                        key={note.remoteId}
                        style={{
                          padding: '12px 14px',
                          borderRadius: 12,
                          backgroundColor: 'var(--bg-canvas)',
                          border: '1px solid var(--border-subtle)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        <CardRichHtml
                          className="card-content"
                          style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}
                          html={frontRaw}
                        />
                        {backRaw && (
                          <CardRichHtml
                            className="card-content"
                            style={{ fontSize: 13, color: 'var(--text-secondary)' }}
                            html={backRaw}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {mediaProgress && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{mediaProgress}</div>
              )}
            </div>

            <div
              style={{
                padding: '14px 20px calc(16px + var(--sab))',
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                justifyContent: 'flex-end',
              }}
            >
              <button
                type="button"
                className="btn btn-secondary"
                disabled={!previewDoc || Boolean(installingMode)}
                onClick={() => void handleInstall('copy')}
              >
                <Copy size={15} />
                <span>{installingMode === 'copy' ? 'Добавление…' : 'Копия'}</span>
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!previewDoc || Boolean(installingMode)}
                onClick={() => void handleInstall('subscribe')}
              >
                <Download size={15} />
                <span>{installingMode === 'subscribe' ? 'Подписка…' : 'Подписка'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};
