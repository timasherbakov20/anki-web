import React, { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return (
      <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
        Приложение установлено на устройство
      </span>
    );
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={compact ? 'btn btn-secondary' : 'btn btn-primary'}
      >
        <Download size={16} />
        <span>Установить на устройство</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowIOSGuide(true)}
        className="btn btn-secondary"
      >
        <Share size={16} />
        <span>{isIOS ? 'На экран «Домой» (iOS)' : 'Инструкция по установке PWA'}</span>
      </button>

      {showIOSGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-guide-title"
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
          onClick={() => setShowIOSGuide(false)}
        >
          <div
            className="surface-card animate-in"
            style={{ width: '100%', maxWidth: 400, padding: 24, boxShadow: 'var(--shadow-float)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <h3 id="pwa-guide-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                Установка как приложение
              </h3>
              <button
                type="button"
                className="icon-btn"
                aria-label="Закрыть инструкцию"
                onClick={() => setShowIOSGuide(false)}
              >
                <X size={18} />
              </button>
            </div>
            <p style={{ margin: '12px 0 0', fontSize: 14, lineHeight: 1.55, color: 'var(--text-secondary)' }}>
              <strong>На iPhone / iPad (Safari):</strong>
              <br />
              1. Нажмите кнопку «Поделиться» в нижней панели Safari.
              <br />
              2. Выберите «На экран “Домой”».
              <br />
              3. Подтвердите «Добавить» — приложение будет работать офлайн в полноэкранном режиме.
            </p>
            <p style={{ margin: '12px 0 0', fontSize: 13, lineHeight: 1.5, color: 'var(--text-muted)' }}>
              На компьютере в Chrome / Edge нажмите значок установки в адресной строке браузера.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%', marginTop: 18 }}
              onClick={() => setShowIOSGuide(false)}
            >
              Понятно
            </button>
          </div>
        </div>
      )}
    </>
  );
};
