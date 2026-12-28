import React, { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { ConflictModal } from './components/ConflictModal';
import { FirstConnectModal } from './components/FirstConnectModal';
import { MediaUploadBanner } from './components/MediaUploadBanner';
import { BottomTabBar, SidebarNav } from './components/Navigation';
import { PWAUpdateBanner } from './components/PWAUpdateBanner';
import { useHashRoute } from './hooks/useHashRoute';
import { AddBrowseScreen } from './screens/AddBrowseScreen';
import { DecksScreen } from './screens/DecksScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { StudyScreen } from './screens/StudyScreen';
import { StatsScreen } from './screens/StatsScreen';
import { AppProvider, useApp } from './state/AppContext';
import { MediaUploadProvider } from './state/MediaUploadContext';

const OfflineBanner: React.FC = () => {
  const [online, setOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  if (online) return null;

  return (
    <div
      role="status"
      style={{
        position: 'fixed',
        top: 'calc(10px + var(--sat))',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 70,
        padding: '6px 14px',
        borderRadius: 10,
        fontSize: 12,
        fontWeight: 600,
        backgroundColor: 'var(--srs-learning)',
        color: '#FFFFFF',
        boxShadow: 'var(--shadow-float)',
        whiteSpace: 'nowrap',
      }}
    >
      Офлайн-режим · данные сохраняются локально
    </div>
  );
};

const AppShell: React.FC = () => {
  const { ready, error, toast, syncStatus, syncError, conflicts } = useApp();
  const { route, navigate } = useHashRoute();
  const [conflictModalOpen, setConflictModalOpen] = useState(false);

  // Auto-open ConflictModal if conflicts exist when user clicks SyncPill
  useEffect(() => {
    if (conflicts.length === 0 && conflictModalOpen) {
      setConflictModalOpen(false);
    }
  }, [conflicts.length, conflictModalOpen]);

  if (!ready) {
    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 14,
          color: 'var(--text-muted)',
        }}
      >
        Загрузка коллекции…
      </div>
    );
  }

  if (error) {
    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
        }}
      >
        <div className="surface-card" style={{ padding: 28, maxWidth: 420, textAlign: 'center' }}>
          <h1 style={{ margin: 0, fontSize: 18 }}>Ошибка локальной базы</h1>
          <p style={{ margin: '10px 0 0', fontSize: 14, color: 'var(--text-secondary)' }}>{error}</p>
        </div>
      </div>
    );
  }

  const openConflicts = () => setConflictModalOpen(true);

  return (
    <>
      <OfflineBanner />

      {syncStatus === 'schema_blocked' && (
        <div
          role="alert"
          style={{
            backgroundColor: 'var(--rate-again-soft)',
            color: 'var(--rate-again)',
            borderBottom: '1px solid var(--rate-again)',
            padding: '10px 16px',
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            textAlign: 'center',
          }}
        >
          <ShieldAlert size={16} />
          <span>{syncError || 'Обновите приложение перед синхронизацией'}</span>
        </div>
      )}

      {route.name === 'study' ? (
        <StudyScreen deckId={route.deckId} onNavigate={navigate} />
      ) : (
        <div className="app-shell">
          <SidebarNav route={route} onNavigate={navigate} onOpenConflicts={openConflicts} />

          <main className="main-scroll">
            <div className="main-inner">
              {route.name === 'decks' && (
                <DecksScreen onNavigate={navigate} onOpenConflicts={openConflicts} />
              )}
              {route.name === 'library' && <LibraryScreen onNavigate={navigate} />}
              {route.name === 'add' && (
                <AddBrowseScreen
                  editNoteId={route.noteId}
                  presetDeckId={route.presetDeckId}
                  onNavigate={navigate}
                />
              )}
              {route.name === 'stats' && <StatsScreen />}
              {route.name === 'settings' && (
                <SettingsScreen onOpenConflicts={openConflicts} onNavigate={navigate} />
              )}
            </div>
          </main>

          <BottomTabBar route={route} onNavigate={navigate} />
        </div>
      )}

      <MediaUploadBanner
        hidden={route.name === 'settings'}
        onOpenSettings={() => navigate({ name: 'settings' })}
      />
      <PWAUpdateBanner hidden={route.name === 'study'} />
      <FirstConnectModal />
      <ConflictModal open={conflictModalOpen} onClose={() => setConflictModalOpen(false)} />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="animate-in"
          style={{
            position: 'fixed',
            left: '50%',
            bottom: 'calc(76px + var(--sab))',
            transform: 'translateX(-50%)',
            zIndex: 80,
            padding: '10px 18px',
            borderRadius: 12,
            fontSize: 13,
            fontWeight: 600,
            backgroundColor: 'var(--text-primary)',
            color: 'var(--bg-surface)',
            boxShadow: 'var(--shadow-float)',
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
          }}
        >
          {toast}
        </div>
      )}
    </>
  );
};

export default function App() {
  return (
    <AppProvider>
      <MediaUploadProvider>
        <AppShell />
      </MediaUploadProvider>
    </AppProvider>
  );
}
