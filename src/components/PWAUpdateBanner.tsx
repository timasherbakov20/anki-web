import React from 'react';
import { RefreshCw, X } from 'lucide-react';
import { usePWAUpdate } from '../hooks/usePWAUpdate';

interface PWAUpdateBannerProps {
  hidden?: boolean;
}

export const PWAUpdateBanner: React.FC<PWAUpdateBannerProps> = ({ hidden = false }) => {
  const { needRefresh, updateApp, dismiss } = usePWAUpdate();

  if (hidden || !needRefresh) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="animate-in"
      style={{
        position: 'fixed',
        left: '50%',
        bottom: 'calc(76px + var(--sab))',
        transform: 'translateX(-50%)',
        zIndex: 75,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '10px 12px 10px 16px',
        borderRadius: 14,
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-strong)',
        boxShadow: 'var(--shadow-float)',
        maxWidth: 'calc(100vw - 24px)',
      }}
    >
      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
        Доступна новая версия — обновить
      </span>
      <button
        type="button"
        className="btn btn-primary"
        style={{ minHeight: 34, padding: '6px 12px', fontSize: 12 }}
        onClick={() => void updateApp()}
      >
        <RefreshCw size={13} />
        <span>Обновить</span>
      </button>
      <button
        type="button"
        className="icon-btn"
        style={{ width: 32, height: 32 }}
        aria-label="Скрыть уведомление об обновлении"
        onClick={dismiss}
      >
        <X size={15} />
      </button>
    </div>
  );
};
