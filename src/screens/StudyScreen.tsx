import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  EyeOff,
  MoreVertical,
  PauseCircle,
  Pencil,
  Undo2,
  Volume2,
} from 'lucide-react';
import {
  buildStudyQueue,
  getDailyProgressForDeck,
  getStudyDay,
  getSubtreeDeckIds,
  parseContentAddressedSha,
  pickNextCard,
  renderCardContent,
  sm2Scheduler,
  stripHtml,
  type Rating,
} from '../core';
import { audioEngine } from '../audio/audioEngine';
import { CardRichHtml } from '../components/CardRichHtml';
import type { AppRoute } from '../hooks/useHashRoute';
import { useApp } from '../state/AppContext';

interface StudyScreenProps {
  deckId: string;
  onNavigate: (next: AppRoute) => void;
}

const RATINGS: Rating[] = [1, 2, 3, 4];

const DATA_MEDIA_SHA_RE = /data-media-sha256=["']([a-f0-9]{64})["']/gi;

function extractImageShasFromHtml(html: string): string[] {
  const result: string[] = [];
  DATA_MEDIA_SHA_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DATA_MEDIA_SHA_RE.exec(html)) !== null) {
    result.push(match[1].toLowerCase());
  }
  return result;
}

function getPlayableAudioShas(refs: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ref of refs) {
    const sha = parseContentAddressedSha(ref);
    if (!sha || seen.has(sha)) continue;
    seen.add(sha);
    out.push(sha);
  }
  return out;
}

export const StudyScreen: React.FC<StudyScreenProps> = ({ deckId, onNavigate }) => {
  const {
    meta,
    notes,
    cards,
    revlog,
    undoStack,
    getPresetForDeck,
    getNoteType,
    reviewCard,
    buryCard,
    toggleSuspendCard,
    undoLast,
    showToast,
  } = useApp();

  const [revealed, setRevealed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [cardShownAt, setCardShownAt] = useState<number>(() => Date.now());
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  const lastAutoPlayedFrontRef = useRef<string | null>(null);
  const lastAutoPlayedBackRef = useRef<string | null>(null);

  const deck = meta?.decks.find((d) => d.id === deckId);
  const rolloverHour = meta?.settings.rolloverHour ?? 4;
  const showKeyboardHints = meta?.settings.showKeyboardHints ?? true;
  const autoPlayAudio = meta?.settings.autoPlayAudio ?? true;
  const autoPlayAudioBack = meta?.settings.autoPlayAudioBack ?? false;

  // Periodic tick so learning steps become due naturally
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  // Close overflow menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const subtree = useMemo(() => {
    if (!meta) return new Set([deckId]);
    return getSubtreeDeckIds(meta.decks, deckId);
  }, [meta, deckId]);

  const preset = getPresetForDeck(deckId);
  const studyDay = getStudyDay(nowTick, rolloverHour);

  const deckCards = useMemo(() => cards.filter((c) => subtree.has(c.deckId)), [cards, subtree]);
  const progress = useMemo(
    () => getDailyProgressForDeck(revlog, subtree, studyDay),
    [revlog, subtree, studyDay],
  );

  const queue = useMemo(
    () => buildStudyQueue(deckCards, preset, progress, nowTick, rolloverHour),
    [deckCards, preset, progress, nowTick, rolloverHour],
  );

  const nextSelection = useMemo(() => pickNextCard(queue), [queue]);
  const activeCard = nextSelection.card;
  const activeNote = useMemo(
    () => (activeCard ? notes.find((n) => n.id === activeCard.noteId) : undefined),
    [activeCard, notes],
  );
  const activeNoteType = activeNote ? getNoteType(activeNote.noteTypeId) : undefined;

  const rendered = useMemo(() => {
    if (!activeCard || !activeNote || !activeNoteType) return null;
    return renderCardContent(activeNote, activeNoteType, activeCard.templateOrdinal);
  }, [activeCard, activeNote, activeNoteType]);

  const previewMap = useMemo(() => {
    if (!activeCard) return null;
    return sm2Scheduler.preview(activeCard, {
      nowMs: nowTick,
      rolloverHour,
      studyDay,
      preset: getPresetForDeck(activeCard.deckId),
    });
  }, [activeCard, nowTick, rolloverHour, studyDay, getPresetForDeck]);

  // Reset reveal state when active card changes
  useEffect(() => {
    setRevealed(false);
    setCardShownAt(Date.now());
    setDragOffset({ x: 0, y: 0 });
    setMenuOpen(false);
    setAudioNotice(null);
  }, [activeCard?.id]);

  // Остановка аудио и освобождение неиспользуемых Blob URL при уходе с экрана изучения
  useEffect(() => {
    return () => {
      audioEngine.stop();
      audioEngine.clearUnusedCache();
    };
  }, []);

  // Предзагрузка аудио для ближайших 2–3 карточек очереди изучения + очистка старых Blob URL
  useEffect(() => {
    const upcoming = [
      ...queue.learningDue,
      ...queue.reviews,
      ...queue.newCards,
      ...queue.learningUpcoming,
    ].slice(0, 4);
    const refsToPreload: string[] = [];
    const keepShas = new Set<string>();

    for (const c of upcoming) {
      const n = notes.find((note) => note.id === c.noteId);
      const nt = n ? getNoteType(n.noteTypeId) : undefined;
      if (!n || !nt) continue;
      const r = renderCardContent(n, nt, c.templateOrdinal);
      for (const ref of [...r.audioFront, ...r.audioBack]) {
        refsToPreload.push(ref);
        const sha = parseContentAddressedSha(ref);
        if (sha) keepShas.add(sha);
      }
      for (const sha of [
        ...extractImageShasFromHtml(r.frontHtml),
        ...extractImageShasFromHtml(r.backHtml),
        ...extractImageShasFromHtml(r.extraHtml),
        ...extractImageShasFromHtml(r.noteHtml),
      ]) {
        keepShas.add(sha);
      }
    }

    audioEngine.pruneCache(keepShas);
    if (refsToPreload.length > 0) {
      audioEngine.preloadRefs(refsToPreload);
    }
  }, [queue, notes, getNoteType]);

  const frontAudioShas = useMemo(
    () => (rendered ? getPlayableAudioShas(rendered.audioFront) : []),
    [rendered],
  );
  const backAudioShas = useMemo(
    () => (rendered ? getPlayableAudioShas(rendered.audioBack) : []),
    [rendered],
  );

  const playSingleSha = useCallback(
    async (sha: string) => {
      audioEngine.unlock();
      setAudioNotice(null);
      const status = await audioEngine.playBySha256(sha);
      if (status === 'offline_missing') {
        setAudioNotice('Аудио недоступно офлайн');
        showToast('Аудио недоступно офлайн');
      } else if (status === 'not_found') {
        setAudioNotice('Аудиофайл не найден');
        showToast('Аудиофайл не найден');
      }
    },
    [showToast],
  );

  const playCardSideAudio = useCallback(
    async (side: 'front' | 'back', allowTtsFallback: boolean) => {
      if (!rendered || !activeNote) return;
      setAudioNotice(null);
      const sideRefs = side === 'front' ? rendered.audioFront : rendered.audioBack;
      const hasContentAddressed = sideRefs.some((r) => parseContentAddressedSha(r) !== null);

      if (hasContentAddressed) {
        const status = await audioEngine.playRefs(sideRefs);
        if (status === 'offline_missing') {
          setAudioNotice('Аудио недоступно офлайн');
          if (allowTtsFallback) showToast('Аудио недоступно офлайн');
        } else if (status === 'not_found') {
          setAudioNotice('Аудиофайл не найден');
          if (allowTtsFallback) showToast('Аудиофайл не найден');
        }
        return;
      }

      if (!allowTtsFallback) return;

      const textSource = rendered.isCloze
        ? stripHtml(revealed ? rendered.backHtml : rendered.frontHtml.replace(/\[[^\]]*\]/g, ''))
        : stripHtml(revealed ? rendered.backHtml : rendered.frontHtml);
      const hasCyrillic = /[а-яА-ЯёЁ]/.test(textSource);
      const ok = audioEngine.speakFallback(textSource, hasCyrillic ? 'ru-RU' : 'en-US');
      if (!ok) {
        showToast('Аудио недоступно на этом устройстве');
      }
    },
    [rendered, activeNote, revealed, showToast],
  );

  // Автовоспроизведение лицевой стороны: только первый [sound:...] клип (без наложения)
  useEffect(() => {
    if (!activeCard || !rendered || !autoPlayAudio) return;
    if (lastAutoPlayedFrontRef.current === activeCard.id) return;
    if (frontAudioShas.length === 0) return;
    lastAutoPlayedFrontRef.current = activeCard.id;
    void audioEngine.playBySha256(frontAudioShas[0]).then((status) => {
      if (status === 'offline_missing') setAudioNotice('Аудио недоступно офлайн');
      else if (status === 'not_found') setAudioNotice('Аудиофайл не найден');
    });
  }, [activeCard, rendered, autoPlayAudio, frontAudioShas]);

  // Автовоспроизведение обратной стороны: только первый [sound:...] клип
  useEffect(() => {
    if (!activeCard || !rendered || !revealed || !autoPlayAudioBack) return;
    const key = `${activeCard.id}:back`;
    if (lastAutoPlayedBackRef.current === key) return;
    if (backAudioShas.length === 0) return;
    lastAutoPlayedBackRef.current = key;
    void audioEngine.playBySha256(backAudioShas[0]).then((status) => {
      if (status === 'offline_missing') setAudioNotice('Аудио недоступно офлайн');
      else if (status === 'not_found') setAudioNotice('Аудиофайл не найден');
    });
  }, [activeCard, rendered, revealed, autoPlayAudioBack, backAudioShas]);

  const handleReveal = useCallback(() => {
    audioEngine.unlock();
    setRevealed(true);
  }, []);

  const handleRate = useCallback(
    async (rating: Rating) => {
      if (!activeCard || !revealed) return;
      audioEngine.unlock();
      audioEngine.stop();
      const elapsed = Math.max(0, Date.now() - cardShownAt);
      setRevealed(false);
      await reviewCard(activeCard, rating, elapsed);
      setNowTick(Date.now());
    },
    [activeCard, revealed, cardShownAt, reviewCard],
  );

  const handlePlayAudio = useCallback(() => {
    audioEngine.unlock();
    const targetSide =
      revealed && rendered?.audioBack.some((r) => parseContentAddressedSha(r) !== null)
        ? 'back'
        : 'front';
    void playCardSideAudio(targetSide, true);
  }, [revealed, rendered, playCardSideAudio]);

  const handleUndo = useCallback(async () => {
    const undone = await undoLast();
    if (undone) {
      setNowTick(Date.now());
      setRevealed(false);
    }
  }, [undoLast]);

  const handleBury = useCallback(async () => {
    if (!activeCard) return;
    setMenuOpen(false);
    await buryCard(activeCard);
    setNowTick(Date.now());
  }, [activeCard, buryCard]);

  const handleSuspend = useCallback(async () => {
    if (!activeCard) return;
    setMenuOpen(false);
    await toggleSuspendCard(activeCard);
    setNowTick(Date.now());
  }, [activeCard, toggleSuspendCard]);

  const handleEdit = useCallback(() => {
    if (!activeNote) return;
    setMenuOpen(false);
    onNavigate({ name: 'add', noteId: activeNote.id });
  }, [activeNote, onNavigate]);

  // Keyboard shortcuts (Space, 1-4, R, Ctrl/Cmd+Z, E, S)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void handleUndo();
        return;
      }

      if (e.code === 'Space') {
        if (!revealed && activeCard) {
          e.preventDefault();
          handleReveal();
        }
        return;
      }

      const key = e.key.toLowerCase();
      if (revealed && ['1', '2', '3', '4'].includes(key)) {
        e.preventDefault();
        void handleRate(Number(key) as Rating);
        return;
      }

      if (key === 'r') {
        e.preventDefault();
        handlePlayAudio();
        return;
      }

      if (key === 'e' && activeNote) {
        e.preventDefault();
        handleEdit();
        return;
      }

      if (key === 's' && activeCard) {
        e.preventDefault();
        void handleSuspend();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeCard, activeNote, revealed, handleReveal, handleRate, handlePlayAudio, handleUndo, handleEdit, handleSuspend]);

  // Mobile swipe gestures (up = reveal, left = Again, right = Good)
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const onTouchMove = (e: React.TouchEvent) => {
    if (!touchStartRef.current) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;
    setDragOffset({ x: Math.max(-100, Math.min(100, dx * 0.5)), y: Math.max(-40, Math.min(40, dy * 0.25)) });
  };

  const onTouchEnd = () => {
    if (!touchStartRef.current) return;
    const { x, y } = dragOffset;
    touchStartRef.current = null;
    setDragOffset({ x: 0, y: 0 });

    if (!revealed && y < -20) {
      handleReveal();
      return;
    }
    if (revealed && x < -38) {
      void handleRate(1);
    } else if (revealed && x > 38) {
      void handleRate(3);
    }
  };

  const learningCount = queue.learningDue.length + queue.learningUpcoming.length;
  const reviewCount = queue.reviews.length;
  const newCount = queue.newCards.length;

  const swipeHintText =
    dragOffset.x < -18 && revealed
      ? 'Снова'
      : dragOffset.x > 18 && revealed
        ? 'Хорошо'
        : null;

  return (
    <div
      style={{
        height: '100dvh',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--bg-canvas)',
        paddingTop: 'var(--sat)',
        paddingLeft: 'var(--sal)',
        paddingRight: 'var(--sar)',
      }}
    >
      {/* Focused Fullscreen Top Bar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '10px 14px',
          maxWidth: 820,
          width: '100%',
          margin: '0 auto',
        }}
      >
        <button
          type="button"
          className="icon-btn"
          aria-label="Вернуться к колодам"
          onClick={() => onNavigate({ name: 'decks' })}
        >
          <ArrowLeft size={20} />
        </button>

        <div style={{ minWidth: 0, flex: 1, textAlign: 'center' }}>
          <div
            style={{
              fontSize: 15,
              fontWeight: 700,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {deck?.name ?? 'Изучение'}
          </div>
          <div
            className="tnum"
            aria-label={`Осталось: новые ${newCount}, учёба ${learningCount}, повтор ${reviewCount}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              fontSize: 12,
              fontWeight: 600,
              marginTop: 2,
            }}
          >
            <span style={{ color: 'var(--srs-new)' }}>{newCount} нов</span>
            <span aria-hidden="true" style={{ color: 'var(--border-strong)' }}>·</span>
            <span style={{ color: 'var(--srs-learning)' }}>{learningCount} уч</span>
            <span aria-hidden="true" style={{ color: 'var(--border-strong)' }}>·</span>
            <span style={{ color: 'var(--srs-review)' }}>{reviewCount} повт</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            type="button"
            className="icon-btn"
            aria-label="Отменить последнее действие"
            disabled={undoStack.length === 0}
            title="Отменить (Ctrl+Z)"
            onClick={() => void handleUndo()}
          >
            <Undo2 size={18} />
          </button>

          <div ref={menuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="icon-btn"
              aria-label="Действия с карточкой"
              aria-expanded={menuOpen}
              disabled={!activeCard}
              onClick={() => setMenuOpen((o) => !o)}
            >
              <MoreVertical size={18} />
            </button>

            {menuOpen && activeCard && (
              <div
                className="surface-card animate-in"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 48,
                  minWidth: 210,
                  padding: 6,
                  zIndex: 50,
                  boxShadow: 'var(--shadow-float)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ width: '100%', justifyContent: 'flex-start', paddingLeft: 12 }}
                  onClick={handleEdit}
                >
                  <Pencil size={15} />
                  <span>Править заметку (E)</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ width: '100%', justifyContent: 'flex-start', paddingLeft: 12 }}
                  onClick={() => void handleBury()}
                >
                  <EyeOff size={15} />
                  <span>Отложить до завтра</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ width: '100%', justifyContent: 'flex-start', paddingLeft: 12 }}
                  onClick={() => void handleSuspend()}
                >
                  <PauseCircle size={15} />
                  <span>Приостановить (S)</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Card Area (scrollable independently so footer rating buttons stay pinned) */}
      <main
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          width: '100%',
          maxWidth: 740,
          margin: '0 auto',
          padding: '12px 16px 20px',
        }}
      >
        {!deck ? (
          <div className="surface-card" style={{ padding: 36, textAlign: 'center', width: '100%' }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>Колода не найдена</h2>
            <p style={{ margin: '8px 0 20px', fontSize: 14, color: 'var(--text-secondary)' }}>
              Возможно, она была удалена.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => onNavigate({ name: 'decks' })}>
              Вернуться к колодам
            </button>
          </div>
        ) : !activeCard || !rendered || !activeNote ? (
          <div className="study-card-surface animate-in" style={{ padding: '44px 28px', textAlign: 'center', width: '100%' }}>
            <div style={{ display: 'inline-flex', color: 'var(--srs-review)', marginBottom: 12 }}>
              <CheckCircle2 size={44} strokeWidth={1.7} />
            </div>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>На сегодня всё готово</h1>
            <p style={{ margin: '8px 0 24px', fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Все запланированные карточки в колоде «{deck.name}» пройдены. Возвращайтесь завтра или добавьте новые заметки.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 10 }}>
              <button type="button" className="btn btn-primary" onClick={() => onNavigate({ name: 'decks' })}>
                К списку колод
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onNavigate({ name: 'add', presetDeckId: deck.id })}
              >
                Добавить карточку
              </button>
            </div>
          </div>
        ) : (
          <article
            className="study-card-surface animate-in"
            data-testid="study-card"
            onTouchStart={onTouchStart}
            onTouchMove={onTouchMove}
            onTouchEnd={onTouchEnd}
            style={{
              width: '100%',
              minHeight: 300,
              margin: 'auto 0',
              padding: '28px 24px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              position: 'relative',
              transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)`,
              transition: touchStartRef.current ? 'none' : 'transform 160ms cubic-bezier(0.16, 1, 0.3, 1)',
            }}
          >
            {/* Quiet card metadata row (zero pills) */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                fontSize: 12,
                color: 'var(--text-muted)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span>
                  {activeCard.state === 'new'
                    ? 'Новая'
                    : activeCard.state === 'learning'
                      ? 'Обучение'
                      : activeCard.state === 'relearning'
                        ? 'Переучивание'
                        : 'Повторение'}
                </span>
                {rendered.isReversed && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Обратная</span>
                  </>
                )}
                {rendered.isCloze && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Пропуск {activeCard.templateOrdinal + 1}</span>
                  </>
                )}
                {nextSelection.isAhead && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Заранее</span>
                  </>
                )}
              </div>

              <button
                type="button"
                className="icon-btn"
                style={{ width: 36, height: 36 }}
                aria-label="Озвучить карточку (R)"
                title="Повторить аудио (R)"
                onClick={handlePlayAudio}
              >
                <Volume2 size={18} />
              </button>
            </div>

            {/* Front / Back Content */}
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                textAlign: 'center',
                padding: '28px 6px',
                gap: 20,
              }}
            >
              {swipeHintText && (
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 700,
                    color: swipeHintText === 'Снова' ? 'var(--rate-again)' : 'var(--rate-good)',
                  }}
                >
                  {swipeHintText}
                </div>
              )}

              {audioNotice && (
                <div
                  role="status"
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--srs-learning)',
                    backgroundColor: 'var(--srs-learning-soft)',
                    padding: '4px 10px',
                    borderRadius: 8,
                  }}
                >
                  {audioNotice}
                </div>
              )}

              <CardRichHtml
                className="card-content"
                style={{
                  fontSize: 'clamp(1.35rem, 3.2vw, 1.9rem)',
                  fontWeight: 600,
                  letterSpacing: '-0.015em',
                  color: 'var(--text-primary)',
                  maxWidth: '34ch',
                }}
                html={rendered.isCloze && revealed ? rendered.backHtml : rendered.frontHtml}
              />

              {frontAudioShas.length > 1 && (
                <div
                  aria-label="Аудио лицевой стороны"
                  style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}
                >
                  {frontAudioShas.map((sha, idx) => (
                    <button
                      key={`front-audio-${sha}`}
                      type="button"
                      className="card-audio-chip"
                      aria-label={`Воспроизвести аудио ${idx + 1} на лицевой стороне`}
                      onClick={() => void playSingleSha(sha)}
                    >
                      <Volume2 size={14} />
                      <span>Аудио {idx + 1}</span>
                    </button>
                  ))}
                </div>
              )}

              {revealed && (
                <>
                  <div
                    aria-hidden="true"
                    style={{ width: '100%', maxWidth: 320, height: 1, backgroundColor: 'var(--border-subtle)' }}
                  />

                  {!rendered.isCloze && (
                    <CardRichHtml
                      className="card-content animate-in"
                      style={{
                        fontSize: 'clamp(1.2rem, 2.6vw, 1.55rem)',
                        fontWeight: 600,
                        color: 'var(--accent)',
                        maxWidth: '38ch',
                      }}
                      html={rendered.backHtml}
                    />
                  )}

                  {rendered.extraHtml && (
                    <CardRichHtml
                      className="card-content animate-in"
                      style={{
                        fontSize: 15,
                        color: 'var(--text-secondary)',
                        maxWidth: '48ch',
                      }}
                      html={rendered.extraHtml}
                    />
                  )}

                  {rendered.noteHtml && (
                    <CardRichHtml
                      className="card-content animate-in"
                      style={{
                        fontSize: 13,
                        color: 'var(--text-muted)',
                        maxWidth: '48ch',
                      }}
                      html={rendered.noteHtml}
                    />
                  )}

                  {backAudioShas.length > 1 && (
                    <div
                      aria-label="Аудио обратной стороны"
                      style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}
                    >
                      {backAudioShas.map((sha, idx) => (
                        <button
                          key={`back-audio-${sha}`}
                          type="button"
                          className="card-audio-chip"
                          aria-label={`Воспроизвести аудио ${idx + 1} на обратной стороне`}
                          onClick={() => void playSingleSha(sha)}
                        >
                          <Volume2 size={14} />
                          <span>Ответ {idx + 1}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Quiet Tags & Ease Metadata */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 12,
                color: 'var(--text-muted)',
                minHeight: 18,
              }}
            >
              <span>
                {activeNote.tags.length > 0
                  ? activeNote.tags.map((t) => `#${t}`).join(' · ')
                  : ''}
              </span>
              <span className="tnum">
                Ease {Math.round(activeCard.easeFactor * 100)}%
              </span>
            </div>
          </article>
        )}
      </main>

      {/* Bottom Thumb-Zone Actions */}
      {deck && activeCard && previewMap && (
        <footer
          style={{
            width: '100%',
            maxWidth: 740,
            margin: '0 auto',
            padding: `8px 16px calc(20px + var(--sab))`,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {!revealed ? (
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%', minHeight: 54, fontSize: 16 }}
              onClick={handleReveal}
            >
              Показать ответ
            </button>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: 8,
              }}
            >
              {RATINGS.map((rating) => {
                const option = previewMap[rating];
                return (
                  <button
                    key={rating}
                    type="button"
                    className={`rate-btn rate-btn-${rating}`}
                    onClick={() => void handleRate(rating)}
                  >
                    <span style={{ fontSize: 14, fontWeight: 700 }}>{option.label}</span>
                    <span className="tnum" style={{ fontSize: 12, opacity: 0.88 }}>
                      {option.formatted}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {showKeyboardHints && (
            <div
              className="hidden lg:flex"
              style={{
                justifyContent: 'center',
                gap: 14,
                fontSize: 11,
                color: 'var(--text-muted)',
              }}
            >
              <span>Space — ответ</span>
              <span>1–4 — оценка</span>
              <span>R — аудио</span>
              <span>Ctrl+Z — отмена</span>
              <span>E — правка</span>
              <span>S — пауза</span>
            </div>
          )}
        </footer>
      )}
    </div>
  );
};
