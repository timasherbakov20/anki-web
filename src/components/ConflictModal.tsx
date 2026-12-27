import React, { useEffect, useState } from 'react';
import { AlertTriangle, Copy, GitMerge, X } from 'lucide-react';
import type { SyncConflict } from '../core';
import { useApp } from '../state/AppContext';

interface ConflictModalProps {
  open: boolean;
  onClose: () => void;
}

function formatTs(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function renderDeletePreview(jsonOrUndefined?: string): string {
  if (!jsonOrUndefined) return 'Заметка удалена';
  try {
    const parsed = JSON.parse(jsonOrUndefined) as Record<string, string>;
    return Object.entries(parsed)
      .filter(([, v]) => Boolean(v?.trim()))
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n');
  } catch {
    return jsonOrUndefined;
  }
}

export const ConflictModal: React.FC<ConflictModalProps> = ({ open, onClose }) => {
  const { conflicts, resolveConflict } = useApp();
  const [manualModeId, setManualModeId] = useState<string | null>(null);
  const [manualValue, setManualValue] = useState('');

  const active: SyncConflict | undefined = conflicts[0];

  useEffect(() => {
    if (active) {
      setManualModeId(null);
      setManualValue(
        active.kind === 'note_field'
          ? (active.localValue ?? '')
          : (active.localNote?.fields.Front ?? active.remoteNote?.fields.Front ?? ''),
      );
    }
  }, [active?.id]);

  if (!open || !active) return null;

  const isDeleteConflict = active.kind === 'note_delete_vs_edit';
  const localText = isDeleteConflict
    ? renderDeletePreview(active.localValue)
    : (active.localValue ?? '—');
  const remoteText = isDeleteConflict
    ? renderDeletePreview(active.remoteValue)
    : (active.remoteValue ?? '—');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="conflict-modal-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        backgroundColor: 'rgba(0, 0, 0, 0.52)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        className="surface-card animate-in"
        style={{
          width: '100%',
          maxWidth: 680,
          maxHeight: '90dvh',
          overflowY: 'auto',
          padding: 24,
          boxShadow: 'var(--shadow-float)',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
            <AlertTriangle size={20} style={{ color: 'var(--rate-again)', marginTop: 2, flexShrink: 0 }} />
            <div>
              <h2 id="conflict-modal-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                Конфликт синхронизации ({conflicts.length})
              </h2>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                {isDeleteConflict
                  ? `Заметка «${active.label}» была удалена на одном устройстве и изменена на другом.`
                  : `Поле «${active.field}» в заметке «${active.label}» изменено по-разному на двух устройствах.`}
              </p>
            </div>
          </div>

          <button type="button" className="icon-btn" aria-label="Закрыть окно конфликтов" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div
            style={{
              padding: 14,
              borderRadius: 12,
              border: '1px solid var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-muted)' }}>
              <strong style={{ color: 'var(--accent)' }}>Моя версия</strong>
              <span className="tnum">{formatTs(active.localUpdatedAt)}</span>
            </div>
            <div style={{ fontSize: 14, whiteSpace: 'pre-wrap', lineHeight: 1.5, overflowWrap: 'break-word' }}>
              {localText}
            </div>
          </div>

          <div
            style={{
              padding: 14,
              borderRadius: 12,
              border: '1px solid var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-muted)' }}>
              <strong style={{ color: 'var(--srs-review)' }}>Версия с GitHub</strong>
              <span className="tnum">{formatTs(active.remoteUpdatedAt)}</span>
            </div>
            <div style={{ fontSize: 14, whiteSpace: 'pre-wrap', lineHeight: 1.5, overflowWrap: 'break-word' }}>
              {remoteText}
            </div>
          </div>
        </div>

        {manualModeId === active.id && !isDeleteConflict && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ fontSize: 13, fontWeight: 600 }}>
              Итоговый текст поля «{active.field}»
            </label>
            <textarea
              className="field-textarea"
              value={manualValue}
              onChange={(e) => setManualValue(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setManualModeId(null)}>
                Отмена
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void resolveConflict(active.id, 'manual', manualValue)}
              >
                Сохранить объединённый текст
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 4 }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void resolveConflict(active.id, 'local')}
          >
            Оставить мою
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void resolveConflict(active.id, 'remote')}
          >
            Взять с GitHub
          </button>
          {!isDeleteConflict && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setManualModeId(active.id)}
            >
              <GitMerge size={15} />
              <span>Объединить вручную</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void resolveConflict(active.id, 'duplicate')}
          >
            <Copy size={15} />
            <span>Сохранить копию</span>
          </button>
        </div>
      </div>
    </div>
  );
};
