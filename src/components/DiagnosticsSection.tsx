import React, { useEffect, useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import {
  DIAGNOSTIC_STAGE_LABELS,
  formatDiagnosticReport,
  type DiagnosticLogEntry,
} from '../core';
import {
  getDiagnosticLogs,
  subscribeDiagnosticLogs,
  wipeDiagnosticLogs,
} from '../services/diagnostics';

interface DiagnosticsSectionProps {
  appVersion: string;
  onNotify?: (text: string) => void;
}

function copyTextFallback(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

function formatEntryTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return new Date(ts).toISOString();
  }
}

export const DiagnosticsSection: React.FC<DiagnosticsSectionProps> = ({
  appVersion,
  onNotify,
}) => {
  const [entries, setEntries] = useState<DiagnosticLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    let active = true;
    void getDiagnosticLogs()
      .then((list) => {
        if (active) setEntries(list);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const unsub = subscribeDiagnosticLogs((next) => {
      if (active) setEntries(next);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const handleCopyReport = async () => {
    const report = formatDiagnosticReport(entries, {
      appVersion,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      online: typeof navigator !== 'undefined' ? navigator.onLine : undefined,
    });

    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
        onNotify?.('Отчёт диагностики скопирован');
        return;
      }
    } catch {
      // Переходим на iOS Safari fallback
    }

    const ok = copyTextFallback(report);
    if (ok) {
      onNotify?.('Отчёт диагностики скопирован');
    } else {
      onNotify?.('Не удалось скопировать отчёт автоматически');
    }
  };

  const handleClear = async () => {
    await wipeDiagnosticLogs();
    setConfirmClear(false);
    onNotify?.('Журнал ошибок очищен');
  };

  return (
    <section
      className="surface-card"
      style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Журнал ошибок</h2>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
            Хранятся последние 50 событий локально. Токены и заголовки авторизации автоматически скрываются.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleCopyReport()}
          >
            <Copy size={15} />
            <span>Скопировать отчёт</span>
          </button>

          {entries.length > 0 &&
            (confirmClear ? (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void handleClear()}
                >
                  Очистить
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setConfirmClear(false)}
                >
                  Отмена
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setConfirmClear(true)}
              >
                <Trash2 size={15} />
                <span>Очистить журнал</span>
              </button>
            ))}
        </div>
      </div>

      {loading ? (
        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Загрузка журнала…</div>
      ) : entries.length === 0 ? (
        <div
          style={{
            padding: '14px 16px',
            borderRadius: 10,
            backgroundColor: 'var(--bg-canvas)',
            border: '1px solid var(--border-subtle)',
            fontSize: 13,
            color: 'var(--text-secondary)',
          }}
        >
          Ошибок не зафиксировано.
        </div>
      ) : (
        <div
          style={{
            maxHeight: 280,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            paddingRight: 2,
          }}
        >
          {entries.map((entry) => (
            <div
              key={entry.id}
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                backgroundColor: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  fontSize: 12,
                  color: 'var(--text-muted)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700, color: 'var(--text-secondary)' }}>
                    {DIAGNOSTIC_STAGE_LABELS[entry.stage]}
                  </span>
                  {typeof entry.status === 'number' && (
                    <span className="mono" style={{ color: 'var(--rate-again)' }}>
                      HTTP {entry.status}
                    </span>
                  )}
                </div>
                <span className="tnum">{formatEntryTime(entry.timestamp)}</span>
              </div>

              <div style={{ fontSize: 13, color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>
                {entry.message}
              </div>

              {entry.url && (
                <div
                  className="mono"
                  style={{ fontSize: 11, color: 'var(--text-muted)', overflowWrap: 'anywhere' }}
                >
                  {entry.url}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
