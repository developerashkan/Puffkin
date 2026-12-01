/**
 * Creature voices, all on-device:
 * - Persian: a Piper neural voice in a worker (macOS has no Persian system voice).
 * - English: the system speech synthesizer, real speaking voices only. macOS ships novelty voices
 *   (Bells, Cellos, Good News, Pipe Organ…) that sing every line; those are never used.
 * Each creature gets its own voice colour (a small pitch/speed offset), kept natural and quick.
 */
export interface VoiceStyle { pitch: number; rate: number }

const isPersian = (s: string) => /[؀-ۿ]/.test(s);

/** Voices that sing, whisper, or sound like 1980s robots. */
const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|junior|organ|pipe organ|ralph|superstar|trinoids|whisper|wobble|zarvox|fred|kathy|princess|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley)\b/i;
/** Natural voices, best first (macOS, then Windows/Chrome OS/Linux local voices). */
const GOOD = [/premium/i, /enhanced/i, /samantha/i, /ava/i, /allison/i, /susan/i, /karen/i, /daniel/i, /moira/i, /tessa/i, /serena/i, /alex/i, /evan/i, /nicky/i, /zoe/i, /tom\b/i, /aria/i, /jenny/i, /zira/i, /david/i, /mark/i];

export function rankVoices(all: { name: string; lang: string; localService: boolean }[], lang: 'en' | 'fa') {
  const pool = all.filter((v) => v.localService && v.lang.toLowerCase().startsWith(lang) && !NOVELTY.test(v.name));
  const score = (n: string) => { const i = GOOD.findIndex((r) => r.test(n)); return i < 0 ? GOOD.length : i; };
  return pool.sort((a, b) => score(a.name) - score(b.name));
}

export class Voices {
  private voices: SpeechSynthesisVoice[] = [];
  enabled = typeof speechSynthesis !== 'undefined';
  /** Neural Persian voice. */
  private piper: Worker | null = null;
  piperStatus: 'off' | 'loading' | 'ready' | 'missing' = 'off';
  piperError = '';
  private nextId = 1;
  private pending = new Map<number, (v: { pcm?: Float32Array; rate?: number; error?: string; ok?: boolean; ms?: number }) => void>();
  /** Audio output for the neural voice (the app's sound context). */
  ctx: AudioContext | null = null;
  out: AudioNode | null = null;
  /** Last synthesis time in ms (harness). */
  lastSynthMs = 0;

  constructor() {
    if (!this.enabled) return;
    const load = () => { this.voices = speechSynthesis.getVoices().filter((v) => v.localService); };
    load();
    speechSynthesis.addEventListener?.('voiceschanged', load);
  }

  async initPiper(voice = 'fa_IR-gyro-medium') {
    if (this.piperStatus !== 'off') return;
    this.piperStatus = 'loading';
    this.piper = new Worker(new URL('./piper.worker.ts', import.meta.url), { type: 'module' });
    this.piper.onmessage = (e) => { const p = this.pending.get(e.data.id); if (p) { this.pending.delete(e.data.id); p(e.data); } };
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    const r = await this.call({ type: 'init', base, voice });
    this.piperStatus = r.ok ? 'ready' : 'missing';
    this.piperError = r.error ?? '';
  }

  private call(msg: Record<string, unknown>) {
    const id = this.nextId++;
    return new Promise<{ pcm?: Float32Array; rate?: number; error?: string; ok?: boolean; ms?: number }>((res) => { this.pending.set(id, res); this.piper!.postMessage({ ...msg, id }); });
  }

  /** The neural voice's raw audio for a line (also used by the harness). */
  async synthFa(text: string, speed = 1.12) {
    if (this.piperStatus !== 'ready') return null;
    const r = await this.call({ type: 'speak', text, speed });
    this.lastSynthMs = r.ms ?? 0;
    return r.pcm && r.rate ? { pcm: r.pcm, rate: r.rate } : null;
  }

  private systemVoice(lang: 'en' | 'fa', style: VoiceStyle) {
    const pool = rankVoices(this.voices, lang) as SpeechSynthesisVoice[];
    if (!pool.length) return null;
    // a few good voices to tell creatures apart, never the bad ones at the end of the list
    const top = pool.slice(0, Math.min(3, pool.length));
    return top[Math.abs(Math.round(style.pitch * 37)) % top.length];
  }

  canSpeak(text: string) {
    if (isPersian(text)) return this.piperStatus === 'ready' || (this.enabled && !!this.systemVoice('fa', { pitch: 1, rate: 1 }));
    return this.enabled && !!this.systemVoice('en', { pitch: 1, rate: 1 });
  }

  /** Speak a line; resolves when done. onStart gets the spoken duration in seconds. */
  async speak(text: string, style: VoiceStyle, onStart?: (seconds: number) => void): Promise<void> {
    if (!text) return;
    if (isPersian(text) && this.piperStatus === 'ready' && this.ctx) {
      const a = await this.synthFa(text, style.rate);
      if (!a) return;
      const ctx = this.ctx;
      const buf = ctx.createBuffer(1, a.pcm.length, a.rate);
      buf.copyToChannel(a.pcm as Float32Array<ArrayBuffer>, 0);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      // a small creature-sized lift; more would turn into a chipmunk
      src.playbackRate.value = Math.max(0.96, Math.min(1.1, 0.94 + (style.pitch - 1) * 0.35));
      const g = ctx.createGain(); g.gain.value = 1.1;
      src.connect(g).connect(this.out ?? ctx.destination);
      const dur = buf.duration / src.playbackRate.value;
      onStart?.(dur);
      return new Promise((res) => { src.onended = () => res(); src.start(); setTimeout(res, dur * 1000 + 500); });
    }
    if (!this.enabled) return;
    const voice = this.systemVoice(isPersian(text) ? 'fa' : 'en', style);
    if (!voice) return;
    return new Promise((res) => {
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice; u.lang = voice.lang;
      u.pitch = Math.max(0.9, Math.min(1.35, style.pitch));
      u.rate = Math.max(1.0, Math.min(1.45, style.rate));
      // speaking rate ~15 chars/s at rate 1
      u.onstart = () => onStart?.(text.length / (15 * u.rate));
      u.onend = () => res(); u.onerror = () => res();
      speechSynthesis.speak(u);
      setTimeout(res, 12000); // never hang a conversation on a stuck synthesizer
    });
  }

  stop() { if (this.enabled) speechSynthesis.cancel(); }

  /** Free the neural voice (its worker holds the model and several threads). */
  dispose() { this.piper?.terminate(); this.piper = null; this.piperStatus = 'off'; this.pending.clear(); }
}
