import React from 'react';
import { AlertTriangle, CloudDownload, GitMerge, X } from 'lucide-react';
import { useApp } from '../state/AppContext';

export const FirstConnectModal: React.FC = () => {
  const { firstConnectPrompt, resolveFirstConnect, syncStatus } = useApp();
  if (!firstConnectPrompt) return null;

  const busy = syncStatus === 'syncing';
  const deckCount = firstConnectPrompt.remoteMeta.decks?.length ?? 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-connect-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 95,
        backgroundColor: 'rgba(0, 0, 0, 0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        className="surface-card animate-in"
        style={{
          width: '100%',
          maxWidth: 500,
          padding: 24,
          boxShadow: 'var(--shadow-float)',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <h2 id="first-connect-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
            В репозитории уже есть данные
          </h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Отменить подключение"
            disabled={busy}
            onClick={() => void resolveFirstConnect('cancel')}
          >
            <X size={18} />
          </button>
        </div>

        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: 'var(--text-secondary)' }}>
          На GitHub найден файл <code>data/meta.json</code> (колод: {deckCount}). Чтобы случайно не перезаписать вашу коллекцию, выберите действие. Перед выполнением автоматически сохранится локальная резервная копия в IndexedDB.
        </p>

        {firstConnectPrompt.isLocalUntouchedDemo && (
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent)',
              fontSize: 13,
              lineHeight: 1.45,
            }}
          >
            Сейчас на этом устройстве открыта нетронутая демо-коллекция — обычно лучше выбрать «Скачать с GitHub и заменить локальные данные».
          </div>
        )}

        {firstConnectPrompt.collectionIdMismatch && (
          <div
            role="alert"
            style={{
              display: 'flex',
              gap: 10,
              padding: 12,
              borderRadius: 10,
              backgroundColor: 'var(--rate-again-soft)',
              color: 'var(--rate-again)',
              fontSize: 13,
              lineHeight: 1.45,
            }}
          >
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>
              Идентификаторы коллекций различаются (<code>collectionId</code>). Убедитесь, что вы подключаете именно свой репозиторий данных.
            </span>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button
            type="button"
            className="btn btn-primary"
            style={{ width: '100%' }}
            disabled={busy}
            onClick={() => void resolveFirstConnect('replace')}
          >
            <CloudDownload size={16} />
            <span>Скачать с GitHub и заменить локальные данные</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ width: '100%' }}
            disabled={busy}
            onClick={() => void resolveFirstConnect('merge')}
          >
            <GitMerge size={16} />
            <span>Слить локальное с GitHub</span>
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ width: '100%' }}
            disabled={busy}
            onClick={() => void resolveFirstConnect('cancel')}
          >
            Отмена
          </button>
        </div>
      </div>
    </div>
  );
};
