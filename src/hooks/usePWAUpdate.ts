import { useCallback, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { APP_VERSION } from '../core';

/**
 * Управляет безопасным обновлением Service Worker (registerType: 'prompt').
 * Никогда не перезагружает страницу автоматически во время учебной сессии.
 */
export function usePWAUpdate() {
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const [checking, setChecking] = useState(false);

  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      registrationRef.current = registration ?? null;
    },
    onRegisterError() {
      // Игнорируем в dev/предпросмотре, где SW отключён
    },
  });

  const checkForUpdates = useCallback(async (): Promise<'update_found' | 'up_to_date' | 'unavailable'> => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return 'unavailable';
    }
    setChecking(true);
    try {
      const reg =
        registrationRef.current ?? (await navigator.serviceWorker.getRegistration()) ?? null;
      if (!reg) return 'unavailable';
      registrationRef.current = reg;
      await reg.update();
      return reg.waiting ? 'update_found' : 'up_to_date';
    } catch {
      return 'unavailable';
    } finally {
      setChecking(false);
    }
  }, []);

  const updateApp = useCallback(async () => {
    await updateServiceWorker(true);
  }, [updateServiceWorker]);

  const dismiss = useCallback(() => {
    setNeedRefresh(false);
    setOfflineReady(false);
  }, [setNeedRefresh, setOfflineReady]);

  return {
    appVersion: APP_VERSION,
    needRefresh,
    offlineReady,
    checking,
    checkForUpdates,
    updateApp,
    dismiss,
  };
}
