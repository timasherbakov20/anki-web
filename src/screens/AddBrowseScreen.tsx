import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Braces, Plus, Search, Trash2, X } from 'lucide-react';
import {
  buildDeckPathMap,
  extractClozeOrdinals,
  getNoteSummaryText,
  renderCardContent,
  type Note,
} from '../core';
import type { AppRoute } from '../hooks/useHashRoute';
import { useApp } from '../state/AppContext';
import { sanitizeCardHtml } from '../utils/sanitize';

interface AddBrowseScreenProps {
  editNoteId?: string;
  presetDeckId?: string;
  onNavigate: (next: AppRoute) => void;
}

export const AddBrowseScreen: React.FC<AddBrowseScreenProps> = ({
  editNoteId,
  presetDeckId,
  onNavigate,
}) => {
  const { meta, notes, cards, getNoteType, saveNote, deleteNote } = useApp();

  const decks = meta?.decks ?? [];
  const noteTypes = meta?.noteTypes ?? [];
  const deckPaths = useMemo(() => buildDeckPathMap(decks), [decks]);

  const [mobileTab, setMobileTab] = useState<'editor' | 'browser'>('editor');
  const [editingId, setEditingId] = useState<string | undefined>(editNoteId);
  const [deckId, setDeckId] = useState<string>(presetDeckId ?? decks[0]?.id ?? '');
  const [noteTypeId, setNoteTypeId] = useState<string>(noteTypes[1]?.id ?? noteTypes[0]?.id ?? '');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [tagsInput, setTagsInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Browser filters
  const [filterDeckId, setFilterDeckId] = useState<string>('all');
  const [filterTag, setFilterTag] = useState<string>('all');
  const [browserSearch, setBrowserSearch] = useState<string>('');

  const clozeTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!deckId && decks.length > 0) setDeckId(presetDeckId ?? decks[0].id);
  }, [decks, deckId, presetDeckId]);

  useEffect(() => {
    if (!noteTypeId && noteTypes.length > 0) setNoteTypeId(noteTypes[0].id);
  }, [noteTypes, noteTypeId]);

  // Load note when editNoteId changes
  useEffect(() => {
    if (!editNoteId) return;
    const found = notes.find((n) => n.id === editNoteId);
    if (found) {
      setEditingId(found.id);
      setDeckId(found.deckId);
      setNoteTypeId(found.noteTypeId);
      setFields({ ...found.fields });
      setTagsInput(found.tags.join(', '));
      setMobileTab('editor');
      setFormError(null);
    }
  }, [editNoteId, notes]);

  const selectedNoteType = noteTypes.find((nt) => nt.id === noteTypeId) ?? noteTypes[0];

  const allTags = useMemo(() => {
    const s = new Set<string>();
    for (const n of notes) for (const t of n.tags) s.add(t);
    return Array.from(s).sort();
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const q = browserSearch.trim().toLowerCase();
    return notes.filter((n) => {
      if (filterDeckId !== 'all' && n.deckId !== filterDeckId) return false;
      if (filterTag !== 'all' && !n.tags.includes(filterTag)) return false;
      if (!q) return true;
      const hay =
        Object.values(n.fields).join(' ').toLowerCase() + ' ' + n.tags.join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [notes, filterDeckId, filterTag, browserSearch]);

  const resetForm = (keepDeck = true) => {
    setEditingId(undefined);
    if (!keepDeck && decks[0]) setDeckId(decks[0].id);
    setFields({});
    setTagsInput('');
    setFormError(null);
    if (editNoteId) {
      onNavigate({ name: 'add' });
    }
  };

  const handleLoadNoteToEdit = (note: Note) => {
    setEditingId(note.id);
    setDeckId(note.deckId);
    setNoteTypeId(note.noteTypeId);
    setFields({ ...note.fields });
    setTagsInput(note.tags.join(', '));
    setFormError(null);
    setMobileTab('editor');
  };

  const handleInsertCloze = () => {
    const el = clozeTextareaRef.current;
    const current = fields.Text ?? '';
    const existingCount = extractClozeOrdinals(current).length;
    const nextIdx = existingCount + 1;

    if (!el) {
      setFields((prev) => ({ ...prev, Text: `${current}{{c${nextIdx}::ответ}}` }));
      return;
    }
    const start = el.selectionStart ?? current.length;
    const end = el.selectionEnd ?? current.length;
    const selected = current.slice(start, end) || 'ответ';
    const insertion = `{{c${nextIdx}::${selected}}}`;
    const updated = current.slice(0, start) + insertion + current.slice(end);
    setFields((prev) => ({ ...prev, Text: updated }));
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + insertion.length, start + insertion.length);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNoteType || !deckId) {
      setFormError('Выберите колоду и тип заметки.');
      return;
    }

    if (selectedNoteType.kind === 'cloze') {
      const text = (fields.Text ?? '').trim();
      if (!text) {
        setFormError('Введите текст заметки с пропуском {{c1::...}}.');
        return;
      }
      if (extractClozeOrdinals(text).length === 0) {
        setFormError('Добавьте хотя бы один пропуск вида {{c1::ответ}}.');
        return;
      }
    } else {
      const front = (fields.Front ?? '').trim();
      const back = (fields.Back ?? '').trim();
      if (!front || !back) {
        setFormError('Заполните оба основных поля: «Лицевая сторона» и «Обратная сторона».');
        return;
      }
    }

    const tags = tagsInput
      .split(',')
      .map((t) => t.trim().replace(/^#/, ''))
      .filter(Boolean);

    setFormError(null);
    await saveNote({
      id: editingId,
      deckId,
      noteTypeId: selectedNoteType.id,
      fields,
      tags: Array.from(new Set(tags)),
    });

    if (editingId) {
      resetForm(true);
    } else {
      setFields({});
      setTagsInput('');
    }
  };

  // Live preview of first generated card
  const preview = useMemo(() => {
    if (!selectedNoteType) return null;
    const dummyNote: Note = {
      id: 'preview',
      deckId,
      noteTypeId: selectedNoteType.id,
      fields,
      fieldUpdatedAt: {},
      tags: [],
      createdAt: 0,
      updatedAt: 0,
    };
    const rendered = renderCardContent(dummyNote, selectedNoteType, 0);
    if (!rendered.frontHtml.trim() && !rendered.backHtml.trim()) return null;
    return rendered;
  }, [selectedNoteType, deckId, fields]);

  const cardCountByNote = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of cards) {
      map.set(c.noteId, (map.get(c.noteId) ?? 0) + 1);
    }
    return map;
  }, [cards]);

  const FIELD_LABELS: Record<string, string> = {
    Front: 'Лицевая сторона (Вопрос)',
    Back: 'Обратная сторона (Ответ)',
    Example: 'Пример использования',
    Note: 'Пометка',
    Text: 'Текст с пропусками (Cloze)',
    Extra: 'Пояснение (после ответа)',
  };

  return (
    <div className="animate-in" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: 'clamp(1.65rem, 2.5vw, 2.1rem)',
              fontWeight: 700,
              letterSpacing: '-0.025em',
            }}
          >
            {editingId ? 'Редактирование заметки' : 'Добавить и браузер'}
          </h1>
          <div style={{ marginTop: 6, fontSize: 13, color: 'var(--text-secondary)' }} className="tnum">
            Заметок: {notes.length} · Карточек: {cards.length}
          </div>
        </div>

        {/* Mobile segmented switch */}
        <div
          className="flex lg:hidden"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            padding: 4,
            borderRadius: 12,
            gap: 4,
            width: '100%',
          }}
        >
          <button
            type="button"
            onClick={() => setMobileTab('editor')}
            style={{
              flex: 1,
              minHeight: 38,
              borderRadius: 9,
              border: 'none',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              backgroundColor: mobileTab === 'editor' ? 'var(--bg-surface)' : 'transparent',
              color: mobileTab === 'editor' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            Редактор
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('browser')}
            style={{
              flex: 1,
              minHeight: 38,
              borderRadius: 9,
              border: 'none',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              backgroundColor: mobileTab === 'browser' ? 'var(--bg-surface)' : 'transparent',
              color: mobileTab === 'browser' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            Браузер ({filteredNotes.length})
          </button>
        </div>
      </header>

      <div
        className="grid gap-6 lg:grid-cols-12"
        style={{ alignItems: 'start' }}
      >
        {/* Left Pane: Note Editor */}
        <section
          className={`surface-card lg:col-span-5 ${mobileTab === 'browser' ? 'hidden lg:block' : 'block'}`}
          style={{ padding: 20 }}
          aria-label="Редактор заметки"
        >
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                Колода
                <select
                  className="field-select"
                  value={deckId}
                  onChange={(e) => setDeckId(e.target.value)}
                >
                  {decks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {deckPaths.get(d.id) ?? d.name}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                Тип заметки
                <select
                  className="field-select"
                  value={noteTypeId}
                  onChange={(e) => setNoteTypeId(e.target.value)}
                >
                  {noteTypes.map((nt) => (
                    <option key={nt.id} value={nt.id}>
                      {nt.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {selectedNoteType?.fields.map((fieldKey, idx) => {
              const isClozeField = selectedNoteType.kind === 'cloze' && idx === 0;
              return (
                <div key={fieldKey} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <label
                      htmlFor={`field-${fieldKey}`}
                      style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}
                    >
                      {FIELD_LABELS[fieldKey] ?? fieldKey}
                    </label>
                    {isClozeField && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ minHeight: 30, padding: '4px 10px', fontSize: 12 }}
                        onClick={handleInsertCloze}
                      >
                        <Braces size={13} />
                        <span>Добавить пропуск</span>
                      </button>
                    )}
                  </div>
                  <textarea
                    id={`field-${fieldKey}`}
                    ref={isClozeField ? clozeTextareaRef : undefined}
                    className="field-textarea"
                    style={{ minHeight: idx < 2 ? 84 : 68 }}
                    placeholder={
                      isClozeField
                        ? 'Например: Столица Японии — {{c1::Токио::город}}.'
                        : fieldKey === 'Front'
                          ? 'Слово, фраза или вопрос'
                          : fieldKey === 'Back'
                            ? 'Перевод или ответ'
                            : 'Необязательно'
                    }
                    value={fields[fieldKey] ?? ''}
                    onChange={(e) =>
                      setFields((prev) => ({ ...prev, [fieldKey]: e.target.value }))
                    }
                  />
                </div>
              );
            })}

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Теги (через запятую)
              <input
                type="text"
                className="field-input"
                placeholder="en, verb, travel"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
              />
            </label>

            {formError && (
              <div role="alert" style={{ fontSize: 13, color: 'var(--rate-again)' }}>
                {formError}
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, paddingTop: 4 }}>
              <button type="submit" className="btn btn-primary" style={{ flex: 1 }}>
                <Plus size={16} />
                <span>{editingId ? 'Сохранить изменения' : 'Добавить заметку'}</span>
              </button>
              {editingId && (
                <button type="button" className="btn btn-secondary" onClick={() => resetForm(true)}>
                  Отмена
                </button>
              )}
            </div>
          </form>

          {/* Compact Live Preview */}
          {preview && (
            <div
              style={{
                marginTop: 18,
                paddingTop: 16,
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }}>
                Предпросмотр карточки
              </div>
              <div
                className="card-content"
                style={{ fontSize: 15, fontWeight: 600 }}
                dangerouslySetInnerHTML={{ __html: sanitizeCardHtml(preview.frontHtml) }}
              />
              {!preview.isCloze && preview.backHtml && (
                <div
                  className="card-content"
                  style={{ fontSize: 14, color: 'var(--accent)' }}
                  dangerouslySetInnerHTML={{ __html: sanitizeCardHtml(preview.backHtml) }}
                />
              )}
            </div>
          )}
        </section>

        {/* Right Pane: Notes / Cards Browser */}
        <section
          className={`surface-card lg:col-span-7 ${mobileTab === 'editor' ? 'hidden lg:block' : 'block'}`}
          style={{ overflow: 'hidden' }}
          aria-label="Браузер заметок"
        >
          <div
            style={{
              padding: 16,
              borderBottom: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ position: 'relative' }}>
              <Search
                size={16}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: 12,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-muted)',
                  pointerEvents: 'none',
                }}
              />
              <input
                type="search"
                className="field-input"
                style={{ paddingLeft: 38, paddingRight: browserSearch ? 38 : 14 }}
                placeholder="Поиск по тексту или тегам…"
                aria-label="Поиск по заметкам"
                value={browserSearch}
                onChange={(e) => setBrowserSearch(e.target.value)}
              />
              {browserSearch && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ position: 'absolute', right: 2, top: '50%', transform: 'translateY(-50%)', width: 38, height: 38 }}
                  aria-label="Очистить поиск заметок"
                  onClick={() => setBrowserSearch('')}
                >
                  <X size={15} />
                </button>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <select
                className="field-select"
                aria-label="Фильтр по колоде"
                value={filterDeckId}
                onChange={(e) => setFilterDeckId(e.target.value)}
              >
                <option value="all">Все колоды</option>
                {decks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>

              <select
                className="field-select"
                aria-label="Фильтр по тегу"
                value={filterTag}
                onChange={(e) => setFilterTag(e.target.value)}
              >
                <option value="all">Все теги</option>
                {allTags.map((t) => (
                  <option key={t} value={t}>
                    #{t}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ maxHeight: 580, overflowY: 'auto' }}>
            {filteredNotes.length === 0 ? (
              <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 14 }}>
                Заметки по заданным фильтрам не найдены.
              </div>
            ) : (
              filteredNotes.map((note) => {
                const nt = getNoteType(note.noteTypeId);
                const summary = nt
                  ? getNoteSummaryText(note, nt)
                  : { primary: Object.values(note.fields)[0] ?? '', secondary: '' };
                const deckName = decks.find((d) => d.id === note.deckId)?.name ?? 'Колода';
                const isSelected = editingId === note.id;
                const cardCnt = cardCountByNote.get(note.id) ?? 0;

                return (
                  <div
                    key={note.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '12px 16px',
                      borderBottom: '1px solid var(--border-subtle)',
                      backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleLoadNoteToEdit(note)}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        textAlign: 'left',
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        cursor: 'pointer',
                        color: 'inherit',
                      }}
                    >
                      <div
                        style={{
                          fontSize: 14,
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {summary.primary}
                      </div>
                      {summary.secondary && (
                        <div
                          style={{
                            fontSize: 13,
                            color: 'var(--text-secondary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            marginTop: 2,
                          }}
                        >
                          {summary.secondary}
                        </div>
                      )}
                      <div
                        className="tnum"
                        style={{
                          fontSize: 12,
                          color: 'var(--text-muted)',
                          marginTop: 4,
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 6,
                        }}
                      >
                        <span>{deckName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{cardCnt} карт.</span>
                        {note.tags.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{note.tags.map((t) => `#${t}`).join(' ')}</span>
                          </>
                        )}
                      </div>
                    </button>

                    {confirmDeleteId === note.id ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className="btn btn-danger"
                          style={{ minHeight: 34, padding: '4px 10px', fontSize: 12 }}
                          onClick={() => {
                            void deleteNote(note.id);
                            if (editingId === note.id) resetForm(true);
                            setConfirmDeleteId(null);
                          }}
                        >
                          Удалить
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 34, height: 34 }}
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
                        style={{ width: 38, height: 38, color: 'var(--text-muted)' }}
                        aria-label={`Удалить заметку «${summary.primary}»`}
                        onClick={() => setConfirmDeleteId(note.id)}
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
