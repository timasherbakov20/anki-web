import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Pin,
  Play,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { computeTodayStats, type Deck } from '../core';
import type { AppRoute } from '../hooks/useHashRoute';
import { useApp } from '../state/AppContext';
import { BrandMark } from '../components/Icons';
import { SyncPill } from '../components/SyncPill';

interface DecksScreenProps {
  onNavigate: (next: AppRoute) => void;
  onOpenConflicts?: () => void;
}

interface DeckNode {
  deck: Deck;
  children: DeckNode[];
  depth: number;
}

function buildDeckTree(decks: Deck[]): DeckNode[] {
  const byParent = new Map<string | null, Deck[]>();
  for (const d of decks) {
    const key = d.parentId && decks.some((p) => p.id === d.parentId) ? d.parentId : null;
    const list = byParent.get(key) ?? [];
    list.push(d);
    byParent.set(key, list);
  }
  const makeNodes = (parentId: string | null, depth: number): DeckNode[] => {
    const items = (byParent.get(parentId) ?? []).slice().sort((a, b) => a.sortOrder - b.sortOrder);
    return items.map((deck) => ({
      deck,
      depth,
      children: makeNodes(deck.id, depth + 1),
    }));
  };
  return makeNodes(null, 0);
}

export const DecksScreen: React.FC<DecksScreenProps> = ({ onNavigate, onOpenConflicts }) => {
  const { meta, cards, revlog, getDeckCounts, getCurrentStudyDay, togglePinDeck, createDeck, deleteDeck } =
    useApp();
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newParentId, setNewParentId] = useState<string>('');
  const [newDesc, setNewDesc] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const decks = meta?.decks ?? [];
  const pinnedIds = meta?.pinnedDeckIds ?? [];

  const tree = useMemo(() => buildDeckTree(decks), [decks]);
  const todayStats = useMemo(
    () => computeTodayStats(revlog, getCurrentStudyDay()),
    [revlog, getCurrentStudyDay],
  );

  const totalDueAll = useMemo(() => {
    const roots = decks.filter((d) => !d.parentId || !decks.some((p) => p.id === d.parentId));
    return roots.reduce(
      (acc, d) => {
        const c = getDeckCounts(d.id);
        return {
          newCount: acc.newCount + c.newCount,
          learningCount: acc.learningCount + c.learningCount,
          reviewCount: acc.reviewCount + c.reviewCount,
          totalDue: acc.totalDue + c.totalDue,
        };
      },
      { newCount: 0, learningCount: 0, reviewCount: 0, totalDue: 0 },
    );
  }, [decks, getDeckCounts]);

  const query = search.trim().toLowerCase();

  const matchesNode = (node: DeckNode): boolean => {
    if (!query) return true;
    const selfMatch =
      node.deck.name.toLowerCase().includes(query) ||
      (node.deck.description ?? '').toLowerCase().includes(query);
    return selfMatch || node.children.some(matchesNode);
  };

  const pinnedDecks = useMemo(
    () =>
      pinnedIds
        .map((id) => decks.find((d) => d.id === id))
        .filter((d): d is Deck => Boolean(d))
        .filter((d) => !query || d.name.toLowerCase().includes(query)),
    [pinnedIds, decks, query],
  );

  const visibleRoots = useMemo(() => tree.filter(matchesNode), [tree, query]);

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setCreateError('Введите название колоды');
      return;
    }
    setCreateError(null);
    await createDeck({
      name: trimmed,
      parentId: newParentId || null,
      description: newDesc,
    });
    setNewName('');
    setNewParentId('');
    setNewDesc('');
    setShowCreate(false);
  };

  const renderNode = (node: DeckNode): React.ReactNode => {
    const { deck, children, depth } = node;
    const counts = getDeckCounts(deck.id);
    const isPinned = pinnedIds.includes(deck.id);
    const hasChildren = children.length > 0;
    const isCollapsed = collapsed.has(deck.id) && !query;
    const filteredChildren = children.filter(matchesNode);
    const isConfirmingDelete = confirmDeleteId === deck.id;

    return (
      <div key={deck.id}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '10px 10px',
            paddingLeft: 10 + depth * 14,
            borderBottom: '1px solid var(--border-subtle)',
            backgroundColor: 'transparent',
            transition: 'background-color 140ms ease',
          }}
        >
          <div style={{ width: 24, display: 'flex', justifyContent: 'center', flexShrink: 0 }}>
            {hasChildren ? (
              <button
                type="button"
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                aria-label={isCollapsed ? `Развернуть «${deck.name}»` : `Свернуть «${deck.name}»`}
                aria-expanded={!isCollapsed}
                onClick={() => toggleCollapse(deck.id)}
              >
                {isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
              </button>
            ) : (
              <span style={{ width: 5, height: 5, borderRadius: 99, backgroundColor: 'var(--border-strong)' }} />
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate({ name: 'study', deckId: deck.id })}
            style={{
              flex: 1,
              minWidth: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              background: 'transparent',
              border: 'none',
              padding: '6px 0',
              textAlign: 'left',
              cursor: 'pointer',
              color: 'inherit',
            }}
          >
            <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: depth === 0 ? 15 : 14,
                    fontWeight: depth === 0 ? 600 : 500,
                    color: 'var(--text-primary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {deck.name}
                  {deck.source && (
                    <span
                      style={{
                        marginLeft: 8,
                        fontSize: 11,
                        fontWeight: 500,
                        color: 'var(--accent)',
                      }}
                    >
                      Подписка v{deck.source.remoteVersion}
                    </span>
                  )}
                </div>
              {deck.description && (
                <div
                  className="hidden sm:block"
                  style={{
                    fontSize: 12,
                    color: 'var(--text-muted)',
                    marginTop: 2,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {deck.description}
                </div>
              )}
            </div>

            <div
              className="tnum"
              aria-label={`Новые ${counts.newCount}, учёба ${counts.learningCount}, повтор ${counts.reviewCount}`}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 28px)',
                alignItems: 'center',
                gap: 4,
                flexShrink: 0,
                fontSize: 13,
                fontWeight: 600,
                textAlign: 'right',
              }}
            >
              <span
                title="Новые"
                style={{ color: counts.newCount > 0 ? 'var(--srs-new)' : 'var(--text-muted)' }}
              >
                {counts.newCount}
              </span>
              <span
                title="Учёба"
                style={{
                  color: counts.learningCount > 0 ? 'var(--srs-learning)' : 'var(--text-muted)',
                }}
              >
                {counts.learningCount}
              </span>
              <span
                title="Повтор"
                style={{
                  color: counts.reviewCount > 0 ? 'var(--srs-review)' : 'var(--text-muted)',
                }}
              >
                {counts.reviewCount}
              </span>
            </div>
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 0, flexShrink: 0 }}>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 34, height: 34, color: isPinned ? 'var(--accent)' : 'var(--text-muted)' }}
              aria-label={isPinned ? `Открепить «${deck.name}»` : `Закрепить «${deck.name}»`}
              aria-pressed={isPinned}
              onClick={() => void togglePinDeck(deck.id)}
            >
              <Pin size={15} fill={isPinned ? 'currentColor' : 'none'} />
            </button>
            {isConfirmingDelete ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  className="btn btn-danger"
                  style={{ minHeight: 32, padding: '4px 8px', fontSize: 12 }}
                  onClick={() => {
                    void deleteDeck(deck.id);
                    setConfirmDeleteId(null);
                  }}
                >
                  Удалить
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32 }}
                  aria-label="Отменить удаление"
                  onClick={() => setConfirmDeleteId(null)}
                >
                  <X size={15} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="icon-btn"
                style={{ width: 34, height: 34, color: 'var(--text-muted)' }}
                aria-label={`Удалить колоду «${deck.name}»`}
                onClick={() => setConfirmDeleteId(deck.id)}
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        </div>

        {hasChildren && !isCollapsed && filteredChildren.map((child) => renderNode(child))}
      </div>
    );
  };

  return (
    <div className="animate-in" style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {/* Mobile-only compact brand row + sync status */}
      <div
        className="flex items-center justify-between lg:hidden"
        style={{ gap: 12 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <BrandMark size={26} />
          <span style={{ fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>Карта</span>
        </div>
        <SyncPill
          compact
          onOpenSettings={() => onNavigate({ name: 'settings' })}
          onOpenConflicts={onOpenConflicts}
        />
      </div>

      {/* Header Row */}
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 16,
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
              textWrap: 'balance',
            }}
          >
            Колоды
          </h1>
          <div
            className="tnum"
            style={{
              marginTop: 6,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 8,
              fontSize: 13,
              color: 'var(--text-secondary)',
            }}
          >
            <span>К повторению: {totalDueAll.totalDue}</span>
            <span aria-hidden="true" style={{ color: 'var(--border-strong)' }}>·</span>
            <span>Пройдено сегодня: {todayStats.reviewedCount}</span>
            <span aria-hidden="true" style={{ color: 'var(--border-strong)' }}>·</span>
            <span>Всего карточек: {cards.length}</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onNavigate({ name: 'library' })}
          >
            <BookOpen size={17} />
            <span>Библиотека</span>
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowCreate(true)}
          >
            <FolderPlus size={17} />
            <span>Новая колода</span>
          </button>
        </div>
      </header>

      {/* Search Bar */}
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
          placeholder="Быстрый поиск колод…"
          aria-label="Быстрый поиск колод"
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

      {/* Pinned Decks Block */}
      {pinnedDecks.length > 0 && (
        <section aria-labelledby="pinned-heading" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2
              id="pinned-heading"
              style={{ margin: 0, fontSize: 14, fontWeight: 600, color: 'var(--text-secondary)' }}
            >
              Закреплённые
            </h2>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
              gap: 14,
            }}
          >
            {pinnedDecks.map((deck) => {
              const counts = getDeckCounts(deck.id);
              return (
                <article
                  key={deck.id}
                  className="surface-card"
                  style={{
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 16,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                    <div style={{ minWidth: 0 }}>
                      <h3
                        style={{
                          margin: 0,
                          fontSize: 16,
                          fontWeight: 700,
                          color: 'var(--text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {deck.name}
                      </h3>
                      {deck.description && (
                        <p
                          style={{
                            margin: '4px 0 0',
                            fontSize: 13,
                            lineHeight: 1.45,
                            color: 'var(--text-muted)',
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {deck.description}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 34, height: 34, color: 'var(--accent)' }}
                      aria-label={`Открепить «${deck.name}»`}
                      onClick={() => void togglePinDeck(deck.id)}
                    >
                      <Pin size={15} fill="currentColor" />
                    </button>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <div className="tnum" style={{ display: 'flex', gap: 10, fontSize: 12, color: 'var(--text-secondary)' }}>
                      <span>
                        Новые: <strong style={{ color: 'var(--srs-new)' }}>{counts.newCount}</strong>
                      </span>
                      <span>
                        Учёба: <strong style={{ color: 'var(--srs-learning)' }}>{counts.learningCount}</strong>
                      </span>
                      <span>
                        Повтор: <strong style={{ color: 'var(--srs-review)' }}>{counts.reviewCount}</strong>
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%' }}
                    onClick={() => onNavigate({ name: 'study', deckId: deck.id })}
                  >
                    <Play size={15} fill="currentColor" />
                    <span>{counts.totalDue > 0 ? `Учить (${counts.totalDue})` : 'Открыть колоду'}</span>
                  </button>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Deck Tree Table */}
      <section aria-labelledby="all-decks-heading" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingLeft: 2, paddingRight: 2 }}>
          <h2
            id="all-decks-heading"
            style={{ margin: 0, fontSize: 14, fontWeight: 600, color: 'var(--text-secondary)' }}
          >
            Все колоды
          </h2>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 28px)',
              gap: 4,
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--text-muted)',
              textAlign: 'right',
              paddingRight: 84,
            }}
          >
            <span style={{ color: 'var(--srs-new)' }}>Нов</span>
            <span style={{ color: 'var(--srs-learning)' }}>Уч</span>
            <span style={{ color: 'var(--srs-review)' }}>Повт</span>
          </div>
        </div>

        <div className="surface-card" style={{ overflow: 'hidden' }}>
          {visibleRoots.length === 0 ? (
            <div style={{ padding: '40px 20px', textAlign: 'center' }}>
              <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
                {query ? 'По вашему запросу колоды не найдены' : 'Колод пока нет'}
              </p>
              <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-muted)' }}>
                {query
                  ? 'Попробуйте изменить поисковый запрос.'
                  : 'Создайте первую колоду, чтобы добавить карточки.'}
              </p>
            </div>
          ) : (
            <div style={{ marginBottom: -1 }}>{visibleRoots.map(renderNode)}</div>
          )}
        </div>
      </section>

      {/* Create Deck Dialog */}
      {showCreate && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-deck-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            backgroundColor: 'rgba(0,0,0,0.48)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setShowCreate(false)}
        >
          <form
            onSubmit={handleCreate}
            className="surface-card animate-in"
            style={{ width: '100%', maxWidth: 440, padding: 24, boxShadow: 'var(--shadow-float)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 id="create-deck-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                Новая колода
              </h3>
              <button
                type="button"
                className="icon-btn"
                aria-label="Закрыть окно"
                onClick={() => setShowCreate(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 18 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 500 }}>
                Название
                <input
                  type="text"
                  className="field-input"
                  placeholder="Например: Немецкий — глаголы"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  autoFocus
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 500 }}>
                Родительская колода (необязательно)
                <select
                  className="field-select"
                  value={newParentId}
                  onChange={(e) => setNewParentId(e.target.value)}
                >
                  <option value="">Без родительской (корневая)</option>
                  {decks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 500 }}>
                Описание (необязательно)
                <input
                  type="text"
                  className="field-input"
                  placeholder="Краткая пометка о содержимом"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                />
              </label>

              {createError && (
                <div role="alert" style={{ fontSize: 13, color: 'var(--rate-again)' }}>
                  {createError}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 22 }}>
              <button type="button" className="btn btn-secondary" onClick={() => setShowCreate(false)}>
                Отмена
              </button>
              <button type="submit" className="btn btn-primary">
                Создать колоду
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
