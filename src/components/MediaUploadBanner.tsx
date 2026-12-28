import React from 'react';
import { CloudUpload, Pause, Play } from 'lucide-react';
import { useMediaUpload } from '../state/MediaUploadContext';

interface MediaUploadBannerProps {
  onOpenSettings: () => void;
  hidden?: boolean;
}

/**
 * Компактный фоновый индикатор выгрузки медиа (отображается только если
 * выгрузка идёт или поставлена на паузу вне экрана Настроек).
 */
export const MediaUploadBanner: React.FC<MediaUploadBannerProps> = ({
  onOpenSettings,
  hidden = false,
}) => {
  const { stats, startUpload, pauseUpload } = useMediaUpload();

  if (hidden || (!stats.running && !(stats.paused && stats.pending > 0))) {
    return null;
  }

  const pct = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;

  return (
    <div
      role="status"
      className="animate-in"
      style={{
        position: 'fixed',
        right: 16,
        bottom: 'calc(72px + var(--sab))',
        zIndex: 45,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 12px',
        borderRadius: 12,
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-subtle)',
        boxShadow: 'var(--shadow-float)',
        fontSize: 12,
      }}
    >
      <CloudUpload size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
      <button
        type="button"
        onClick={onOpenSettings}
        style={{
          background: 'none',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          color: 'var(--text-primary)',
          fontWeight: 600,
          fontSize: 12,
        }}
      >
        <span className="tnum">
          Медиа: {stats.done}/{stats.total} ({pct}%)
        </span>
      </button>
      {stats.running ? (
        <button
          type="button"
          className="icon-btn"
          style={{ width: 32, height: 32 }}
          aria-label="Пауза выгрузки медиа"
          onClick={pauseUpload}
        >
          <Pause size={14} />
        </button>
      ) : (
        <button
          type="button"
          className="icon-btn"
          style={{ width: 32, height: 32 }}
          aria-label="Продолжить выгрузку медиа"
          onClick={() => void startUpload()}
        >
          <Play size={14} />
        </button>
      )}
    </div>
  );
};
