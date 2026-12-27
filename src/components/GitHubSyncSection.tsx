import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  GitBranch,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { SyncPill } from '../components/SyncPill';

interface GitHubSyncSectionProps {
  onOpenConflicts?: () => void;
}

export const GitHubSyncSection: React.FC<GitHubSyncSectionProps> = ({ onOpenConflicts }) => {
  const {
    syncConfig,
    syncStatus,
    syncError,
    rateLimitResetAt,
    pendingChanges,
    lastSyncedAt,
    updateSyncCredentials,
    verifySyncConnection,
    disconnectSync,
    runSyncNow,
    showToast,
  } = useApp();

  const [owner, setOwner] = useState(syncConfig?.owner ?? '');
  const [repo, setRepo] = useState(syncConfig?.repo ?? '');
  const [branch, setBranch] = useState(syncConfig?.branch ?? 'main');
  const [token, setToken] = useState(syncConfig?.token ?? '');
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(syncConfig?.autoSyncEnabled ?? true);
  const [showToken, setShowToken] = useState(false);

  const [verifying, setVerifying] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [countdownSec, setCountdownSec] = useState(0);

  useEffect(() => {
    if (syncConfig) {
      setOwner(syncConfig.owner);
      setRepo(syncConfig.repo);
      setBranch(syncConfig.branch || 'main');
      setToken(syncConfig.token);
      setAutoSyncEnabled(syncConfig.autoSyncEnabled);
    }
  }, [syncConfig?.owner, syncConfig?.repo, syncConfig?.branch, syncConfig?.autoSyncEnabled, syncConfig?.token]);

  useEffect(() => {
    if (!rateLimitResetAt) {
      setCountdownSec(0);
      return;
    }
    const tick = () => setCountdownSec(Math.max(0, Math.ceil((rateLimitResetAt - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [rateLimitResetAt]);

  const busy = verifying || syncStatus === 'syncing';
  const isConfigured = Boolean(owner.trim() && repo.trim() && branch.trim() && token.trim());

  const handleVerify = async () => {
    setVerifyMessage(null);
    if (!isConfigured) {
      setVerifyMessage({ ok: false, text: 'Заполните owner, repo, branch и Fine-grained PAT.' });
      return;
    }
    setVerifying(true);
    try {
      const saved = await updateSyncCredentials({ owner, repo, branch, token, autoSyncEnabled });
      const res = await verifySyncConnection({
        owner: saved.owner,
        repo: saved.repo,
        branch: saved.branch,
        token: saved.token,
      });
      const pushHint = res.permissions?.push === false ? ' (Внимание: нет прав на запись!)' : '';
      setVerifyMessage({
        ok: res.permissions?.push !== false,
        text: res.hasRemoteData
          ? `Доступ подтверждён: ${res.repoFullName} (${branch}). Найден data/meta.json (v${res.remoteMeta?.schemaVersion ?? 1})${pushHint}.`
          : `Доступ подтверждён: ${res.repoFullName} (${branch}). data/meta.json пока отсутствует — первая синхронизация загрузит вашу коллекцию${pushHint}.`,
      });
      showToast('Токен и права проверены');
    } catch (err) {
      setVerifyMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Не удалось проверить подключение.',
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleSyncNow = async () => {
    setVerifyMessage(null);
    if (!isConfigured) {
      setVerifyMessage({ ok: false, text: 'Сначала заполните параметры подключения и токен.' });
      return;
    }
    const saved = await updateSyncCredentials({ owner, repo, branch, token, autoSyncEnabled });
    await runSyncNow(saved);
  };

  const handleToggleAutoSync = async (checked: boolean) => {
    setAutoSyncEnabled(checked);
    if (syncConfig?.token) {
      await updateSyncCredentials({ owner, repo, branch, token, autoSyncEnabled: checked });
    }
  };

  return (
    <section
      className="surface-card"
      aria-labelledby="github-sync-heading"
      style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <GitBranch size={18} style={{ color: 'var(--accent)' }} />
          <h2 id="github-sync-heading" style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
            Синхронизация GitHub
          </h2>
        </div>
        <SyncPill compact onOpenConflicts={onOpenConflicts} />
      </div>

      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
        Прямой обмен данными через GitHub Git Data API в отдельный приватный репозиторий (атомарные коммиты и 3-way merge). Токен хранится <strong>только локально в IndexedDB</strong> и не попадает в экспорт, URL или консоль.
      </p>

      <div
        style={{
          padding: 12,
          borderRadius: 10,
          backgroundColor: 'var(--bg-canvas)',
          border: '1px solid var(--border-subtle)',
          fontSize: 12,
          lineHeight: 1.5,
          color: 'var(--text-secondary)',
        }}
      >
        Права Fine-grained PAT: <strong>Only select repositories</strong> → выберите ваш приватный репозиторий данных → <strong>Repository permissions → Contents: Read and write</strong>.
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
          Owner (логин или орг.)
          <input
            type="text"
            className="field-input"
            autoComplete="off"
            placeholder="octocat"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
          Repository
          <input
            type="text"
            className="field-input"
            autoComplete="off"
            placeholder="karta-data"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
          Branch
          <input
            type="text"
            className="field-input"
            autoComplete="off"
            placeholder="main"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
          />
        </label>
      </div>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
        Fine-grained PAT
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <input
            type={showToken ? 'text' : 'password'}
            className="field-input mono"
            autoComplete="new-password"
            spellCheck={false}
            placeholder="github_pat_…"
            style={{ paddingRight: 46 }}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <button
            type="button"
            className="icon-btn"
            aria-label={showToken ? 'Скрыть токен' : 'Показать токен'}
            style={{ position: 'absolute', right: 2, width: 40, height: 40 }}
            onClick={() => setShowToken((v) => !v)}
          >
            {showToken ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>
      </label>

      <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, cursor: 'pointer' }}>
        <input
          type="checkbox"
          style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
          checked={autoSyncEnabled}
          onChange={(e) => void handleToggleAutoSync(e.target.checked)}
        />
        <span>Автосинхронизация (через 6 сек. после изменений и при возврате к вкладке)</span>
      </label>

      {(lastSyncedAt || pendingChanges > 0) && (
        <div className="tnum" style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          {lastSyncedAt && (
            <span>
              Последний синк: {new Date(lastSyncedAt).toLocaleString('ru-RU')}
            </span>
          )}
          {pendingChanges > 0 && <span>В очереди изменений: {pendingChanges}</span>}
        </div>
      )}

      {verifyMessage && (
        <div
          role={verifyMessage.ok ? 'status' : 'alert'}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            padding: 12,
            borderRadius: 10,
            fontSize: 13,
            lineHeight: 1.45,
            backgroundColor: verifyMessage.ok ? 'var(--srs-review-soft)' : 'var(--rate-again-soft)',
            color: verifyMessage.ok ? 'var(--srs-review)' : 'var(--rate-again)',
          }}
        >
          {verifyMessage.ok && <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />}
          <span>{verifyMessage.text}</span>
        </div>
      )}

      {syncError && !verifyMessage && (
        <div
          role="alert"
          style={{
            padding: 12,
            borderRadius: 10,
            fontSize: 13,
            lineHeight: 1.45,
            backgroundColor: 'var(--rate-again-soft)',
            color: 'var(--rate-again)',
          }}
        >
          {syncError}
          {countdownSec > 0 ? ` (повтор через ${countdownSec} с)` : ''}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => void handleVerify()}
        >
          <ShieldCheck size={16} />
          <span>{verifying ? 'Проверка…' : 'Проверить токен и права'}</span>
        </button>

        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || countdownSec > 0}
          onClick={() => void handleSyncNow()}
        >
          <RefreshCw size={16} className={syncStatus === 'syncing' ? 'animate-spin' : undefined} />
          <span>
            {syncStatus === 'syncing'
              ? 'Синхронизация…'
              : countdownSec > 0
                ? `Ждите ${countdownSec} с`
                : 'Синхронизировать сейчас'}
          </span>
        </button>

        {(syncConfig?.token || token) && (
          confirmDisconnect ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  void disconnectSync();
                  setToken('');
                  setVerifyMessage(null);
                  setConfirmDisconnect(false);
                }}
              >
                Подтвердить отключение
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setConfirmDisconnect(false)}>
                Отмена
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setConfirmDisconnect(true)}
            >
              <Trash2 size={15} />
              <span>Отключить и удалить токен с устройства</span>
            </button>
          )
        )}
      </div>
    </section>
  );
};
