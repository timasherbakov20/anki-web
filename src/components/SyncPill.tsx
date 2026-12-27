import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CloudOff,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { useApp } from '../state/AppContext';

interface SyncPillProps {
  onOpenSettings?: () => void;
  onOpenConflicts?: () => void;
  compact?: boolean;
}

export const SyncPill: React.FC<SyncPillProps> = ({
  onOpenSettings,
  onOpenConflicts,
  compact = false,
}) => {
  const {
    syncStatus,
    syncError,
    pendingChanges,
    conflicts,
    rateLimitResetAt,
    runSyncNow,
  } = useApp();

  const [countdownSec, setCountdownSec] = useState<number>(0);

  useEffect(() => {
    if (!rateLimitResetAt) {
      setCountdownSec(0);
      return;
    }
    const tick = () => {
      const left = Math.max(0, Math.ceil((rateLimitResetAt - Date.now()) / 1000));
      setCountdownSec(left);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [rateLimitResetAt]);

  let label = 'Локальный режим';
  let color = 'var(--text-muted)';
  let Icon: React.ComponentType<{ size?: number; className?: string }> = CloudOff;
  let title = 'Синхронизация GitHub не настроена — нажмите для настройки';

  if (syncStatus === 'synced') {
    label = pendingChanges > 0 ? `В очереди: ${pendingChanges}` : 'Синхронизировано';
    color = pendingChanges > 0 ? 'var(--srs-learning)' : 'var(--srs-review)';
    Icon = pendingChanges > 0 ? RefreshCw : Check;
    title = pendingChanges > 0 ? 'Есть несинхронизированные изменения' : 'Все данные синхронизированы с GitHub';
  } else if (syncStatus === 'syncing') {
    label = 'Синхронизация...';
    color = 'var(--accent)';
    Icon = Loader2;
    title = 'Выполняется обмен данными с GitHub';
  } else if (syncStatus === 'offline') {
    label = pendingChanges > 0 ? `Офлайн (в очереди: ${pendingChanges})` : 'Офлайн';
    color = 'var(--srs-learning)';
    Icon = CloudOff;
    title = 'Нет связи — изменения сохранены локально';
  } else if (syncStatus === 'conflict') {
    label = `Конфликт: ${conflicts.length}`;
    color = 'var(--rate-again)';
    Icon = AlertTriangle;
    title = 'Нажмите, чтобы разрешить конфликты синхронизации';
  } else if (syncStatus === 'schema_blocked') {
    label = 'Нужно обновление';
    color = 'var(--rate-again)';
    Icon = ShieldAlert;
    title = syncError ?? 'Обновите приложение перед синхронизацией';
  } else if (syncStatus === 'error') {
    label = countdownSec > 0 ? `Лимит API (${countdownSec}с)` : 'Ошибка';
    color = 'var(--rate-again)';
    Icon = AlertTriangle;
    title = syncError ?? 'Ошибка синхронизации';
  }

  const handleClick = () => {
    if (syncStatus === 'conflict' && onOpenConflicts) {
      onOpenConflicts();
      return;
    }
    if (syncStatus === 'synced' || syncStatus === 'error') {
      if (countdownSec > 0) {
        onOpenSettings?.();
        return;
      }
      if (syncStatus === 'error') {
        onOpenSettings?.();
        return;
      }
      void runSyncNow();
      return;
    }
    onOpenSettings?.();
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      title={title}
      aria-label={`Статус синхронизации: ${label}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        minHeight: compact ? 30 : 32,
        padding: compact ? '2px 8px' : '4px 10px',
        borderRadius: 9,
        border: syncStatus === 'conflict' || syncStatus === 'error' || syncStatus === 'schema_blocked'
          ? '1px solid var(--rate-again)'
          : '1px solid transparent',
        backgroundColor:
          syncStatus === 'conflict' || syncStatus === 'error' || syncStatus === 'schema_blocked'
            ? 'var(--rate-again-soft)'
            : 'transparent',
        color,
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        flexShrink: 0,
        transition: 'background-color 140ms ease, opacity 140ms ease',
      }}
    >
      <Icon
        size={14}
        className={syncStatus === 'syncing' ? 'animate-spin' : undefined}
      />
      <span>{label}</span>
    </button>
  );
};
