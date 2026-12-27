import { getMediaBlob } from '../storage';

/**
 * AudioEngine, устойчивый к ограничениям iOS Safari:
 * - разблокировка аудиоконтекста/HTMLAudioElement по первому жесту пользователя;
 * - воспроизведение Blob из IndexedDB через URL.createObjectURL с освобождением памяти.
 */
class AudioEngine {
  private unlocked = false;
  private currentAudio: HTMLAudioElement | null = null;
  private currentObjectUrl: string | null = null;
  private audioCtx: AudioContext | null = null;

  public unlock(): void {
    if (this.unlocked || typeof window === 'undefined') return;
    this.unlocked = true;
    try {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioContextCtor) {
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
      // iOS Safari может отклонить вызов вне прямого жеста — повторим на следующем клике
      this.unlocked = false;
    }
  }

  public stop(): void {
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.src = '';
      this.currentAudio = null;
    }
    if (this.currentObjectUrl) {
      URL.revokeObjectURL(this.currentObjectUrl);
      this.currentObjectUrl = null;
    }
  }

  public async playBlob(blob: Blob): Promise<void> {
    this.unlock();
    this.stop();
    const url = URL.createObjectURL(blob);
    this.currentObjectUrl = url;
    const audio = new Audio(url);
    audio.setAttribute('playsinline', 'true');
    this.currentAudio = audio;

    const cleanup = () => {
      if (this.currentObjectUrl === url) {
        URL.revokeObjectURL(url);
        this.currentObjectUrl = null;
      }
      if (this.currentAudio === audio) {
        this.currentAudio = null;
      }
    };

    audio.addEventListener('ended', cleanup, { once: true });
    audio.addEventListener('error', cleanup, { once: true });
    await audio.play();
  }

  public async playBySha256(sha256: string): Promise<boolean> {
    const blob = await getMediaBlob(sha256);
    if (!blob) return false;
    await this.playBlob(blob);
    return true;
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
}

export const audioEngine = new AudioEngine();
