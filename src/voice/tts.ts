/**
 * Creature voices with the system's speech synthesizer, local voices only (on macOS they are all
 * on-device). Each creature gets its own pitch and rate; Persian text uses a Persian voice when the
 * system has one.
 */
export interface VoiceStyle { pitch: number; rate: number }

const isPersian = (s: string) => /[؀-ۿ]/.test(s);

export class Voices {
  private voices: SpeechSynthesisVoice[] = [];
  enabled = typeof speechSynthesis !== 'undefined';
  constructor() {
    if (!this.enabled) return;
    const load = () => { this.voices = speechSynthesis.getVoices().filter((v) => v.localService); };
    load();
    speechSynthesis.addEventListener?.('voiceschanged', load);
  }

  canSpeak(text: string) {
    const lang = isPersian(text) ? 'fa' : 'en';
    return this.enabled && this.voices.some((v) => v.lang.toLowerCase().startsWith(lang));
  }

  /** Speak a line; resolves when done (or immediately if no suitable local voice). */
  speak(text: string, style: VoiceStyle, onBoundary?: () => void): Promise<void> {
    if (!this.enabled || !text) return Promise.resolve();
    const lang = isPersian(text) ? 'fa' : 'en';
    const pool = this.voices.filter((v) => v.lang.toLowerCase().startsWith(lang));
    if (!pool.length) return Promise.resolve();
    const voice = pool[Math.abs(Math.round(style.pitch * 100)) % pool.length];
    return new Promise((res) => {
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice; u.lang = voice.lang;
      u.pitch = Math.max(0, Math.min(2, style.pitch));
      u.rate = Math.max(0.6, Math.min(1.6, style.rate));
      u.onboundary = () => onBoundary?.();
      u.onend = () => res(); u.onerror = () => res();
      speechSynthesis.speak(u);
      setTimeout(res, 12000); // never hang a conversation on a stuck synthesizer
    });
  }

  stop() { if (this.enabled) speechSynthesis.cancel(); }
}
