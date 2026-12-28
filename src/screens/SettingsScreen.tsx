import React, { useEffect, useRef, useState } from 'react';
import { Download, Plus, RefreshCw, RotateCcw, Trash2, Upload } from 'lucide-react';
import {
  DEFAULT_LIBRARY_URL,
  validateLibraryUrl,
  type Sm2Preset,
  type ThemeMode,
} from '../core';
import type { AppRoute } from '../hooks/useHashRoute';
import { usePWAUpdate } from '../hooks/usePWAUpdate';
import { useApp } from '../state/AppContext';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { GitHubSyncSection } from '../components/GitHubSyncSection';
import { ApkgImportSection } from '../components/ApkgImportSection';
import { DiagnosticsSection } from '../components/DiagnosticsSection';

export const SettingsScreen: React.FC<{
  onOpenConflicts?: () => void;
  onNavigate?: (next: AppRoute) => void;
}> = ({ onOpenConflicts, onNavigate }) => {
  const {
    meta,
    updateSettings,
    updatePreset,
    exportBackupJson,
    importBackupJson,
    resetDemo,
    showToast,
  } = useApp();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activePreset = meta?.presets[0];

  const [learningStepsText, setLearningStepsText] = useState('');
  const [relearningStepsText, setRelearningStepsText] = useState('');
  const [presetDraft, setPresetDraft] = useState<Sm2Preset | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [newCatalogUrl, setNewCatalogUrl] = useState('');
  const [catalogUrlError, setCatalogUrlError] = useState<string | null>(null);
  const { appVersion, needRefresh, checking, checkForUpdates, updateApp } = usePWAUpdate();

  useEffect(() => {
    if (!activePreset) return;
    setPresetDraft({ ...activePreset });
    setLearningStepsText(activePreset.learningSteps.join(' '));
    setRelearningStepsText(activePreset.relearningSteps.join(' '));
  }, [activePreset]);

  const settings = meta?.settings;
  if (!settings || !presetDraft) return null;

  const parseSteps = (text: string, fallback: number[]): number[] => {
    const parsed = text
      .split(/[\s,;]+/)
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n) && n > 0);
    return parsed.length > 0 ? parsed : fallback;
  };

  const handleSavePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    const updated: Sm2Preset = {
      ...presetDraft,
      learningSteps: parseSteps(learningStepsText, [1, 10]),
      relearningSteps: parseSteps(relearningStepsText, [10]),
    };
    await updatePreset(updated);
  };

  const handleExport = async () => {
    setBackupError(null);
    const json = await exportBackupJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const dateStr = new Date().toISOString().slice(0, 10);
    a.download = `karta-backup-${dateStr}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Файл бэкапа скачан');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupError(null);
    try {
      const text = await file.text();
      await importBackupJson(text);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Ошибка чтения файла бэкапа.');
    }
  };

  const themes: Array<{ id: ThemeMode; label: string }> = [
    { id: 'auto', label: 'Авто' },
    { id: 'light', label: 'Светлая' },
    { id: 'dark', label: 'Тёмная' },
  ];

  return (
    <div className="animate-in" style={{ display: 'flex', flexDirection: 'column', gap: 22, maxWidth: 820 }}>
      <header>
        <h1
          style={{
            margin: 0,
            fontSize: 'clamp(1.65rem, 2.5vw, 2.1rem)',
            fontWeight: 700,
            letterSpacing: '-0.025em',
          }}
        >
          Настройки
        </h1>
        <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
          Оформление, учебный день, алгоритм SM-2 и локальные резервные копии.
        </p>
      </header>

      {/* Appearance & Study Day */}
      <section className="surface-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 18 }}>
        <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Внешний вид и расписание</h2>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>Тема оформления</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Светлая, тёмная или как в системе</div>
          </div>

          <div
            role="radiogroup"
            aria-label="Тема оформления"
            style={{
              display: 'inline-flex',
              backgroundColor: 'var(--bg-canvas)',
              border: '1px solid var(--border-subtle)',
              padding: 3,
              borderRadius: 10,
              gap: 2,
            }}
          >
            {themes.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={settings.theme === t.id}
                onClick={() => void updateSettings({ theme: t.id })}
                style={{
                  minHeight: 34,
                  padding: '0 14px',
                  borderRadius: 7,
                  border: settings.theme === t.id ? '1px solid var(--border-strong)' : '1px solid transparent',
                  cursor: 'pointer',
                  fontSize: 13,
                  fontWeight: 600,
                  backgroundColor: settings.theme === t.id ? 'var(--bg-surface-hover)' : 'transparent',
                  color: settings.theme === t.id ? 'var(--text-primary)' : 'var(--text-secondary)',
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingTop: 14,
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>Смена учебного дня (rolloverHour)</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              По умолчанию 04:00 локального времени
            </div>
          </div>

          <select
            className="field-select tnum"
            aria-label="Час смены учебного дня"
            style={{ width: 130 }}
            value={settings.rolloverHour}
            onChange={(e) => void updateSettings({ rolloverHour: Number(e.target.value) })}
          >
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, '0')}:00
              </option>
            ))}
          </select>
        </div>

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingTop: 14,
            borderTop: '1px solid var(--border-subtle)',
            cursor: 'pointer',
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>Подсказки горячих клавиш</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Показывать внизу экрана изучения на ПК</div>
          </div>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: 'var(--accent)' }}
            checked={settings.showKeyboardHints}
            onChange={(e) => void updateSettings({ showKeyboardHints: e.target.checked })}
          />
        </label>

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingTop: 14,
            borderTop: '1px solid var(--border-subtle)',
            cursor: 'pointer',
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>Автовоспроизведение аудио (лицевая сторона)</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Проигрывать при открытии карточки</div>
          </div>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: 'var(--accent)' }}
            checked={settings.autoPlayAudio}
            onChange={(e) => void updateSettings({ autoPlayAudio: e.target.checked })}
          />
        </label>

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingTop: 14,
            borderTop: '1px solid var(--border-subtle)',
            cursor: 'pointer',
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>Автовоспроизведение аудио (оборотная сторона)</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Проигрывать после нажатия «Показать ответ»</div>
          </div>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: 'var(--accent)' }}
            checked={Boolean(settings.autoPlayAudioBack)}
            onChange={(e) => void updateSettings({ autoPlayAudioBack: e.target.checked })}
          />
        </label>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingTop: 14,
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 600 }}>Установка PWA</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Работает офлайн с экрана «Домой»</div>
          </div>
          <PWAInstallButton compact />
        </div>
      </section>

      {/* SM-2 Preset Editor */}
      <section className="surface-card" style={{ padding: 20 }}>
        <form onSubmit={handleSavePreset} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Параметры планировщика SM-2</h2>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
              Пресет: {presetDraft.name}. В типе карточки заложен переход на FSRS в будущих обновлениях.
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Шаги обучения (мин)
              <input
                type="text"
                className="field-input tnum"
                value={learningStepsText}
                onChange={(e) => setLearningStepsText(e.target.value)}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Шаги переучивания (мин)
              <input
                type="text"
                className="field-input tnum"
                value={relearningStepsText}
                onChange={(e) => setRelearningStepsText(e.target.value)}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Новых карточек в день
              <input
                type="number"
                min={0}
                max={999}
                className="field-input tnum"
                value={presetDraft.newCardsPerDay}
                onChange={(e) => setPresetDraft({ ...presetDraft, newCardsPerDay: Number(e.target.value) })}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Лимит повторов в день
              <input
                type="number"
                min={0}
                max={9999}
                className="field-input tnum"
                value={presetDraft.maxReviewsPerDay}
                onChange={(e) => setPresetDraft({ ...presetDraft, maxReviewsPerDay: Number(e.target.value) })}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Интервал выпуска (д)
              <input
                type="number"
                min={1}
                max={365}
                className="field-input tnum"
                value={presetDraft.graduatingInterval}
                onChange={(e) => setPresetDraft({ ...presetDraft, graduatingInterval: Number(e.target.value) })}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Интервал «Легко» (д)
              <input
                type="number"
                min={1}
                max={365}
                className="field-input tnum"
                value={presetDraft.easyInterval}
                onChange={(e) => setPresetDraft({ ...presetDraft, easyInterval: Number(e.target.value) })}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Начальный Ease
              <input
                type="number"
                step={0.05}
                min={1.3}
                max={5}
                className="field-input tnum"
                value={presetDraft.startingEase}
                onChange={(e) => setPresetDraft({ ...presetDraft, startingEase: Number(e.target.value) })}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Макс. интервал (д)
              <input
                type="number"
                min={30}
                max={36500}
                className="field-input tnum"
                value={presetDraft.maximumInterval}
                onChange={(e) => setPresetDraft({ ...presetDraft, maximumInterval: Number(e.target.value) })}
              />
            </label>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 6 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, cursor: 'pointer' }}>
              <input
                type="checkbox"
                style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
                checked={presetDraft.buryNewSiblings}
                onChange={(e) => setPresetDraft({ ...presetDraft, buryNewSiblings: e.target.checked })}
              />
              <span>Усыплять новые соседние карточки (bury new siblings)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, cursor: 'pointer' }}>
              <input
                type="checkbox"
                style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
                checked={presetDraft.buryReviewSiblings}
                onChange={(e) => setPresetDraft({ ...presetDraft, buryReviewSiblings: e.target.checked })}
              />
              <span>Усыплять повторяемые соседние карточки (bury review siblings)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, cursor: 'pointer' }}>
              <input
                type="checkbox"
                style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
                checked={presetDraft.fuzzEnabled}
                onChange={(e) => setPresetDraft({ ...presetDraft, fuzzEnabled: e.target.checked })}
              />
              <span>Случайный разброс длинных интервалов (fuzzing)</span>
            </label>
          </div>

          <div>
            <button type="submit" className="btn btn-primary">
              Сохранить параметры SM-2
            </button>
          </div>
        </form>
      </section>

      {/* JSON Backup Export/Import */}
      <section className="surface-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Резервная копия (JSON v1)</h2>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
            Экспортирует всю коллекцию в шардированный формат v1 (meta, decks, srs, revlog, tombstones).
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <button type="button" className="btn btn-secondary" onClick={() => void handleExport()}>
            <Download size={16} />
            <span>Экспорт JSON</span>
          </button>

          <button type="button" className="btn btn-secondary" onClick={() => fileInputRef.current?.click()}>
            <Upload size={16} />
            <span>Импорт JSON</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => void handleImportFile(e)}
          />

          {confirmReset ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  void resetDemo();
                  setConfirmReset(false);
                }}
              >
                Подтвердить сброс
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setConfirmReset(false)}>
                Отмена
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmReset(true)}>
              <RotateCcw size={15} />
              <span>Сбросить к демо-данным</span>
            </button>
          )}
        </div>

        {backupError && (
          <div role="alert" style={{ fontSize: 13, color: 'var(--rate-again)' }}>
            {backupError}
          </div>
        )}
      </section>

      {/* GitHub Sync (Stage 2) */}
      <GitHubSyncSection onOpenConflicts={onOpenConflicts} />

      {/* Stage 3.1: 3-step .apkg Import & Background Media Upload */}
      <ApkgImportSection onNavigate={onNavigate} />

      {/* Stage 3.2: Public Library Sources */}
      <section className="surface-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Источники публичной библиотеки</h2>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
            Подключение статических каталогов <code>index.json</code> с GitHub Pages или любого публичного <code>https://</code> адреса (без PAT).
          </p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 12px',
              borderRadius: 10,
              backgroundColor: 'var(--bg-canvas)',
              border: '1px solid var(--border-subtle)',
              fontSize: 13,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600 }}>Встроенный каталог</div>
              <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                {DEFAULT_LIBRARY_URL}
              </div>
            </div>
            <span style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>По умолчанию</span>
          </div>

          {(settings.customLibraryUrls ?? []).map((url) => (
            <div
              key={url}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '10px 12px',
                borderRadius: 10,
                backgroundColor: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
                fontSize: 13,
              }}
            >
              <span className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                {url}
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 34, height: 34, color: 'var(--text-muted)' }}
                aria-label={`Удалить источник ${url}`}
                onClick={() => {
                  const next = (settings.customLibraryUrls ?? []).filter((u) => u !== url);
                  void updateSettings({ customLibraryUrls: next });
                  showToast('Источник удалён');
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const res = validateLibraryUrl(newCatalogUrl);
            if (!res.ok) {
              setCatalogUrlError(res.error);
              return;
            }
            const existing = settings.customLibraryUrls ?? [];
            if (res.url === DEFAULT_LIBRARY_URL || existing.includes(res.url)) {
              setCatalogUrlError('Этот каталог уже добавлен.');
              return;
            }
            setCatalogUrlError(null);
            void updateSettings({ customLibraryUrls: [...existing, res.url] });
            setNewCatalogUrl('');
            showToast('Источник библиотеки добавлен');
          }}
          style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}
        >
          <input
            type="url"
            className="field-input"
            style={{ flex: '1 1 260px' }}
            placeholder="https://user.github.io/karta-library/index.json"
            aria-label="URL публичного каталога index.json"
            value={newCatalogUrl}
            onChange={(e) => {
              setNewCatalogUrl(e.target.value);
              if (catalogUrlError) setCatalogUrlError(null);
            }}
          />
          <button type="submit" className="btn btn-secondary">
            <Plus size={16} />
            <span>Добавить</span>
          </button>
        </form>
        {catalogUrlError && (
          <div role="alert" style={{ fontSize: 13, color: 'var(--rate-again)' }}>
            {catalogUrlError}
          </div>
        )}
      </section>

      {/* Built-in Diagnostics: Local Error Log */}
      <DiagnosticsSection appVersion={appVersion} onNotify={showToast} />

      {/* Stage 3.2: App Version & Safe SW Update Check */}
      <section className="surface-card" style={{ padding: 20, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>О приложении</h2>
          <div className="tnum" style={{ marginTop: 4, fontSize: 13, color: 'var(--text-secondary)' }}>
            Версия {appVersion} · схема данных v1
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {needRefresh && (
            <button type="button" className="btn btn-primary" onClick={() => void updateApp()}>
              <RefreshCw size={15} />
              <span>Обновить сейчас</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={checking}
            onClick={async () => {
              const res = await checkForUpdates();
              if (res === 'update_found') {
                showToast('Доступна новая версия — нажмите «Обновить сейчас»');
              } else if (res === 'up_to_date') {
                showToast('У вас установлена последняя версия');
              } else {
                showToast('Проверка обновлений доступна на опубликованном сайте (HTTPS)');
              }
            }}
          >
            <RefreshCw size={15} className={checking ? 'animate-spin' : undefined} />
            <span>{checking ? 'Проверка…' : 'Проверить обновления'}</span>
          </button>
        </div>
      </section>
    </div>
  );
};
