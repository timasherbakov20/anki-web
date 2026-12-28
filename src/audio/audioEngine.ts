import { parseContentAddressedSha } from '../core';
import { getMediaBlob } from '../storage';

export type PlayAudioStatus = 'played' | 'offline_missing' | 'not_found' | 'blocked';

export type RemoteMediaLoader = (sha256: string) => Promise<Blob | null>;

const MAX_CACHE_URLS = 24;
// Крошечный валидный silent WAV (44 байта) для разблокировки HTMLAudioElement на iOS Safari
const SILENT_WAV_DATA_URL =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

/**
 * Safari-safe AudioEngine:
 * - переиспользует один HTMLAudioElement, разблокированный на первом жесте пользователя;
 * - воспроизводит Blob из IndexedDB через URL.createObjectURL() (в обход проблем Safari с byte-range и SW);
 * - предзагружает и кэширует objectURL для ближайших 2–3 карточек очереди изучения;
 * - при отсутствии Blob локально подтягивает файл с GitHub (если подключён remoteLoader).
 */
class AudioEngine {
  private unlocked = false;
  private audioEl: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private urlCache = new Map<string, string>(); // sha256 -> objectUrl
  private inflightLoads = new Map<string, Promise<Blob | null>>();
  private remoteLoader: RemoteMediaLoader | null = null;

  public setRemoteMediaLoader(loader: RemoteMediaLoader | null): void {
    this.remoteLoader = loader;
  }

  private getAudioElement(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.audioEl) {
      const el = new Audio();
      el.setAttribute('playsinline', 'true');
      el.setAttribute('webkit-playsinline', 'true');
      el.preload = 'auto';
      this.audioEl = el;
    }
    return this.audioEl;
  }

  public unlock(): void {
    if (this.unlocked || typeof window === 'undefined') return;
    this.unlocked = true;

    try {
      const el = this.getAudioElement();
      if (el) {
        const prevSrc = el.src;
        if (!prevSrc) {
          el.src = SILENT_WAV_DATA_URL;
          el.muted = true;
          const playPromise = el.play();
          if (playPromise && typeof playPromise.then === 'function') {
            playPromise
              .then(() => {
                el.pause();
                el.currentTime = 0;
                el.muted = false;
              })
              .catch(() => {
                el.muted = false;
                this.unlocked = false;
              });
          }
        }
      }

      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioContextCtor && !this.audioCtx) {
        this.audioCtx = new AudioContextCtor();
        if (this.audioCtx.state === 'suspended') {
          void this.audioCtx.resume();
        }
        const buffer = this.audioCtx.createBuffer(1, 1, 22050);
        const source = this.audioCtx.createBufferSource();
        source.buffer = buffer;
        source.connect(this.audioCtx.destination);
        source.start(0);
      }
    } catch {
      this.unlocked = false;
    }
  }

  public stop(): void {
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      } catch {
        // ignore pause errors
      }
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  private setCachedUrl(sha256: string, blob: Blob): string {
    const existing = this.urlCache.get(sha256);
    if (existing) {
      // Перемещаем в конец (LRU)
      this.urlCache.delete(sha256);
      this.urlCache.set(sha256, existing);
      return existing;
    }

    while (this.urlCache.size >= MAX_CACHE_URLS) {
      const oldestKey = this.urlCache.keys().next().value;
      if (!oldestKey) break;
      const oldestUrl = this.urlCache.get(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
      this.urlCache.delete(oldestKey);
    }

    const url = URL.createObjectURL(blob);
    this.urlCache.set(sha256, url);
    return url;
  }

  public async resolveMediaBlob(sha256: string): Promise<{ blob: Blob | null; offline: boolean }> {
    const normalized = sha256.toLowerCase();
    const localBlob = await getMediaBlob(normalized);
    if (localBlob) {
      return { blob: localBlob, offline: false };
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { blob: null, offline: true };
    }

    if (!this.remoteLoader) {
      return { blob: null, offline: false };
    }

    let pending = this.inflightLoads.get(normalized);
    if (!pending) {
      pending = this.remoteLoader(normalized).finally(() => {
        this.inflightLoads.delete(normalized);
      });
      this.inflightLoads.set(normalized, pending);
    }

    const remoteBlob = await pending;
    return { blob: remoteBlob, offline: false };
  }

  public async getMediaObjectUrl(sha256: string): Promise<string | null> {
    const normalized = sha256.toLowerCase();
    const cached = this.urlCache.get(normalized);
    if (cached) return cached;

    const { blob } = await this.resolveMediaBlob(normalized);
    if (!blob) return null;
    return this.setCachedUrl(normalized, blob);
  }

  /**
   * Предзагрузка аудио для ближайших 2–3 карточек очереди изучения.
   */
  public preloadRefs(refs: string[]): void {
    const seen = new Set<string>();
    for (const ref of refs) {
      const sha = parseContentAddressedSha(ref);
      if (!sha || seen.has(sha) || this.urlCache.has(sha)) continue;
      seen.add(sha);
      void this.getMediaObjectUrl(sha).catch(() => {
        // молча игнорируем сбой предзагрузки
      });
    }
  }

  public async playBlob(blob: Blob): Promise<PlayAudioStatus> {
    this.unlock();
    const el = this.getAudioElement();
    if (!el) return 'blocked';

    const url = URL.createObjectURL(blob);
    try {
      el.pause();
      el.src = url;
      el.muted = false;
      el.currentTime = 0;
      await el.play();
      el.addEventListener(
        'ended',
        () => {
          URL.revokeObjectURL(url);
        },
        { once: true },
      );
      return 'played';
    } catch {
      URL.revokeObjectURL(url);
      return 'blocked';
    }
  }

  public async playBySha256(sha256: string): Promise<PlayAudioStatus> {
    const normalized = sha256.toLowerCase();
    // Сразу разблокируем элемент в рамках текущего user gesture
    this.unlock();
    const el = this.getAudioElement();
    if (!el) return 'blocked';

    // Быстрый путь: если objectURL уже предзагружен — play() вызывается синхронно!
    const cachedUrl = this.urlCache.get(normalized);
    if (cachedUrl) {
      try {
        el.pause();
        if (el.src !== cachedUrl) {
          el.src = cachedUrl;
        }
        el.muted = false;
        el.currentTime = 0;
        await el.play();
        return 'played';
      } catch {
        return 'blocked';
      }
    }

    const { blob, offline } = await this.resolveMediaBlob(normalized);
    if (!blob) {
      return offline ? 'offline_missing' : 'not_found';
    }

    const url = this.setCachedUrl(normalized, blob);
    try {
      el.pause();
      el.src = url;
      el.muted = false;
      el.currentTime = 0;
      await el.play();
      return 'played';
    } catch {
      return 'blocked';
    }
  }

  /**
   * Проигрывает список ссылок `[sound:...]` (последовательно или первую доступную).
   */
  public async playRefs(refs: string[]): Promise<PlayAudioStatus> {
    if (refs.length === 0) return 'not_found';
    let lastStatus: PlayAudioStatus = 'not_found';
    for (const ref of refs) {
      const sha = parseContentAddressedSha(ref);
      if (!sha) continue;
      const status = await this.playBySha256(sha);
      if (status === 'played') return 'played';
      lastStatus = status;
    }
    return lastStatus;
  }

  /**
   * Мягкая резервная озвучка через SpeechSynthesis, если mp3-аудио ещё не прикреплено.
   */
  public speakFallback(text: string, lang = 'en-US'): boolean {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
    const clean = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return false;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.lang = lang;
      utterance.rate = 0.95;
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      return false;
    }
  }

  public clearCache(): void {
    for (const url of this.urlCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.urlCache.clear();
  }
}

export const audioEngine = new AudioEngine();
