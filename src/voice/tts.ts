/**
 * Creature voices, all on-device, each clearly its own person:
 * - Persian: three Piper neural speakers in a worker, each at several natural vocal sizes (deep,
 *   normal, small), spoken at a normal human pace.
 * - English: the system's real speaking voices (never the macOS novelty voices that sing).
 * Nobody shares a voice while another is still free.
 */
export interface VoiceStyle {
  /** Persian speaker model. */
  fa: string;
  /** Vocal size: 1 = as recorded, above = smaller/younger, below = bigger/deeper. */
  size: number;
  /** Speaking pace: 1 = normal conversation. */
  pace: number;
  /** Which English system voice (index into the ranked list). */
  en: number;
}

const isPersian = (s: string) => /[\u0600-\u06FF]/.test(s);

/** Voices that sing, whisper, or sound like 1980s robots. */
const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|junior|organ|pipe organ|ralph|superstar|trinoids|whisper|wobble|zarvox|fred|kathy|princess|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley)\b/i;
/** Natural voices, best first (macOS, then Windows/Chrome OS/Linux local voices). */
const GOOD = [/premium/i, /enhanced/i, /samantha/i, /ava/i, /allison/i, /susan/i, /karen/i, /daniel/i, /moira/i, /tessa/i, /serena/i, /alex/i, /evan/i, /nicky/i, /zoe/i, /tom\b/i, /rishi/i, /aria/i, /jenny/i, /zira/i, /david/i, /mark/i];

export function rankVoices(all: { name: string; lang: string; localService: boolean }[], lang: 'en' | 'fa') {
  const pool = all.filter((v) => v.localService && v.lang.toLowerCase().startsWith(lang) && !NOVELTY.test(v.name));
  const score = (n: string) => { const i = GOOD.findIndex((r) => r.test(n)); return i < 0 ? GOOD.length : i; };
  return pool.sort((a, b) => score(a.name) - score(b.name));
}

export const FA_MODELS = ['fa_IR-gyro-medium', 'fa_IR-amir-medium', 'fa_IR-ganji-medium'];
/** Ordered so that the first few creatures sound as different as possible. */
export const CAST: { key: string; fa: string; size: number; pace: number }[] = [
  { key: 'warm', fa: FA_MODELS[0], size: 1.0, pace: 1.0 },
  { key: 'child', fa: FA_MODELS[2], size: 1.36, pace: 0.96 },
  { key: 'deep', fa: FA_MODELS[1], size: 0.84, pace: 0.94 },
  { key: 'bright', fa: FA_MODELS[1], size: 1.22, pace: 1.04 },
  { key: 'calm', fa: FA_MODELS[2], size: 0.92, pace: 0.92 },
  { key: 'tiny', fa: FA_MODELS[0], size: 1.46, pace: 1.0 },
  { key: 'gruff', fa: FA_MODELS[0], size: 0.8, pace: 0.97 },
  { key: 'light', fa: FA_MODELS[2], size: 1.12, pace: 1.02 },
];
/** Piper's recorded pace is brisk: this length brings it to an ordinary conversation. */
export const NATURAL_LENGTH = 1.14;

interface Reply { pcm?: Float32Array; rate?: number; error?: string; ok?: boolean; ms?: number }

export class Voices {
  private voices: SpeechSynthesisVoice[] = [];
  enabled = typeof speechSynthesis !== 'undefined';
  private piper: Worker | null = null;
  piperStatus: 'off' | 'loading' | 'ready' | 'missing' = 'off';
  piperError = '';
  /** Persian speakers loaded so far. */
  readonly faVoices: string[] = [];
  private nextId = 1;
  private pending = new Map<number, (v: Reply) => void>();
  /** Audio output for the neural voice (the app's sound context). */
  ctx: AudioContext | null = null;
  out: AudioNode | null = null;
  /** Last synthesis time in ms (harness). */
  lastSynthMs = 0;
  private taken = new Map<number, number>();

  constructor() {
    if (!this.enabled) return;
    const load = () => { this.voices = speechSynthesis.getVoices().filter((v) => v.localService); };
    load();
    speechSynthesis.addEventListener?.('voiceschanged', load);
  }

  async initPiper(models = FA_MODELS) {
    if (this.piperStatus !== 'off') return;
    this.piperStatus = 'loading';
    this.piper = new Worker(new URL('./piper.worker.ts', import.meta.url), { type: 'module' });
    this.piper.onmessage = (e) => {
      if (e.data.voice && (e.data.first || e.data.more)) { this.faVoices.push(e.data.voice); this.piperStatus = 'ready'; return; }
      const p = this.pending.get(e.data.id); if (p) { this.pending.delete(e.data.id); p(e.data); }
    };
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    const r = await this.call({ type: 'init', base, voices: models });
    this.piperStatus = r.ok ? 'ready' : 'missing';
    this.piperError = r.error ?? '';
  }

  private call(msg: Record<string, unknown>) {
    const id = this.nextId++;
    return new Promise<Reply>((res) => { this.pending.set(id, res); this.piper!.postMessage({ ...msg, id }); });
  }

  /** A voice nobody else is using, the wished one if it is free. `owner` gives it back with release(). */
  cast(owner: number, wish?: string): VoiceStyle {
    const used = new Map<number, number>();
    for (const [o, v] of this.taken) if (o !== owner) used.set(v, (used.get(v) ?? 0) + 1);
    const w = CAST.findIndex((c) => c.key === wish);
    let pick = w >= 0 && !used.has(w) ? w : 0;
    if (!(w >= 0 && !used.has(w))) for (let i = 0, best = Infinity; i < CAST.length; i++) { const n = used.get(i) ?? 0; if (n < best) { best = n; pick = i; } }
    this.taken.set(owner, pick);
    const c = CAST[pick];
    return { fa: c.fa, size: c.size, pace: c.pace, en: pick };
  }
  release(owner: number) { this.taken.delete(owner); }

  /** The neural voice's audio for a line as it will be heard: samples plus the playback rate. */
  async synthFa(text: string, v: VoiceStyle) {
    if (this.piperStatus !== 'ready') return null;
    const model = this.faVoices.includes(v.fa) ? v.fa : this.faVoices[0];
    // played faster by `size` (smaller voice), so it is spoken that much slower: the pace stays normal
    const r = await this.call({ type: 'speak', text, voice: model, length: (NATURAL_LENGTH * v.size) / v.pace });
    this.lastSynthMs = r.ms ?? 0;
    return r.pcm && r.rate ? { pcm: r.pcm, rate: r.rate, playback: v.size } : null;
  }

  private systemVoice(lang: 'en' | 'fa', v: VoiceStyle) {
    const pool = rankVoices(this.voices, lang) as SpeechSynthesisVoice[];
    return pool.length ? pool[v.en % Math.min(8, pool.length)] : null;
  }

  canSpeak(text: string) {
    const any: VoiceStyle = { fa: '', size: 1, pace: 1, en: 0 };
    if (isPersian(text)) return this.piperStatus === 'ready' || (this.enabled && !!this.systemVoice('fa', any));
    return this.enabled && !!this.systemVoice('en', any);
  }

  /** Get a line ready (so the next sentence follows without a gap), then play it when called. */
  async prepare(text: string, v: VoiceStyle): Promise<((onStart?: (seconds: number) => void) => Promise<void>) | null> {
    if (!text) return null;
    if (isPersian(text) && this.piperStatus === 'ready' && this.ctx) {
      const a = await this.synthFa(text, v);
      if (!a) return null;
      const ctx = this.ctx;
      const buf = ctx.createBuffer(1, a.pcm.length, a.rate);
      buf.copyToChannel(a.pcm as Float32Array<ArrayBuffer>, 0);
      return (onStart) => {
        const src = ctx.createBufferSource();
        src.buffer = buf; src.playbackRate.value = a.playback;
        const g = ctx.createGain(); g.gain.value = 1.1;
        src.connect(g).connect(this.out ?? ctx.destination);
        const dur = buf.duration / a.playback;
        onStart?.(dur);
        return new Promise((res) => { src.onended = () => res(); src.start(); setTimeout(res, dur * 1000 + 500); });
      };
    }
    const voice = this.enabled ? this.systemVoice(isPersian(text) ? 'fa' : 'en', v) : null;
    if (!voice) return null;
    return (onStart) => new Promise((res) => {
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice; u.lang = voice.lang;
      u.pitch = Math.max(0.8, Math.min(1.25, 1 + (v.size - 1) * 0.5));
      u.rate = Math.max(0.88, Math.min(1.02, v.pace * 0.97));
      u.onstart = () => onStart?.(text.length / (14 * u.rate));
      u.onend = () => res(); u.onerror = () => res();
      speechSynthesis.speak(u);
      setTimeout(res, 15000); // never hang a conversation on a stuck synthesizer
    });
  }

  stop() { if (this.enabled) speechSynthesis.cancel(); }

  /** Free the neural voice (its worker holds the model and several threads). */
  dispose() { this.piper?.terminate(); this.piper = null; this.piperStatus = 'off'; this.pending.clear(); this.faVoices.length = 0; }
}
