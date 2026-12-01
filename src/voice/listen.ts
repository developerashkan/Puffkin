/**
 * Push-to-talk capture from the microphone (the same stream the blow detector uses) + the Whisper
 * worker. Hold the Talk button or the T key; it also stops by itself after a short silence.
 */
export class Listener {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, (v: { text?: string; error?: string; ok?: boolean }) => void>();
  status: 'off' | 'loading' | 'ready' | 'missing' = 'off';
  error = '';
  recording = false;
  level = 0;
  private chunks: Float32Array[] = [];
  private node?: ScriptProcessorNode;
  private rate = 48000;
  private silentT = 0;
  private spoke = false;
  private noise = 0.004;
  private peak = 0;
  /** Language Whisper detected for the last utterance. */
  lastLang: 'en' | 'fa' = 'en';
  onAutoStop: () => void = () => {};

  constructor() {
    this.worker = new Worker(new URL('./stt.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => { const p = this.pending.get(e.data.id); if (p) { this.pending.delete(e.data.id); p(e.data); } };
  }

  private call(msg: Record<string, unknown>, transfer: Transferable[] = []) {
    const id = this.nextId++;
    return new Promise<{ text?: string; error?: string; ok?: boolean }>((res) => { this.pending.set(id, res); this.worker.postMessage({ ...msg, id }, transfer); });
  }

  async init() {
    if (this.status !== 'off') return;
    this.status = 'loading';
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    const r = await this.call({ type: 'init', base });
    this.status = r.ok ? 'ready' : 'missing';
    this.error = r.error ?? '';
  }

  /** Start capturing from a mic source node. */
  start(ctx: AudioContext, source: AudioNode) {
    if (this.recording) return;
    this.recording = true; this.chunks = []; this.silentT = 0; this.spoke = false; this.peak = 0; this.noise = 0.004;
    this.rate = ctx.sampleRate;
    const node = ctx.createScriptProcessor(4096, 1, 1);
    node.onaudioprocess = (e) => {
      if (!this.recording) return;
      const d = new Float32Array(e.inputBuffer.getChannelData(0));
      this.chunks.push(d);
      let s = 0; for (let i = 0; i < d.length; i += 8) s += d[i] * d[i];
      this.level = Math.sqrt(s / (d.length / 8));
      const dt = d.length / this.rate;
      this.peak = Math.max(this.peak, this.level);
      // laptop mics without auto-gain are quiet: compare against the room's own noise level
      if (this.chunks.length <= 3) this.noise = Math.max(0.0015, Math.min(this.noise, this.level));
      const speaking = this.level > Math.max(0.005, this.noise * 3);
      if (speaking) { this.spoke = true; this.silentT = 0; } else this.silentT += dt;
      const total = this.chunks.length * 4096 / this.rate;
      // a short pause ends the turn, so the answer comes sooner
      if ((this.spoke && this.silentT > 0.75) || total > 9) this.onAutoStop();
    };
    source.connect(node);
    node.connect(ctx.destination); // ScriptProcessor needs a sink; it outputs silence
    this.node = node;
  }

  /** Stop and transcribe (language auto-detected between Persian and English). Null if nothing was said. */
  async stop(fallback: 'english' | 'persian'): Promise<string | null> {
    if (!this.recording) return null;
    this.recording = false;
    this.node?.disconnect();
    this.node = undefined;
    this.error = '';
    const pcm = resampleTo16k(this.chunks, this.rate);
    if (pcm.length < 16000 * 0.4) { this.error = 'too short'; return null; }
    // even if the level gate never fired, let Whisper decide when there was any signal at all
    if (!this.spoke && this.peak < 0.002) { this.error = 'no sound from the microphone'; return null; }
    // normalise quiet recordings so Whisper hears them
    let mx = 0; for (let i = 0; i < pcm.length; i++) mx = Math.max(mx, Math.abs(pcm[i]));
    if (mx > 0 && mx < 0.5) { const g = Math.min(20, 0.7 / mx); for (let i = 0; i < pcm.length; i++) pcm[i] *= g; }
    const r = await this.call({ type: 'transcribe', audio: pcm, language: 'auto', fallback }, [pcm.buffer]) as { text?: string; error?: string; lang?: string };
    if (r.error) { this.error = r.error; return null; }
    this.lastLang = r.lang === 'fa' ? 'fa' : 'en';
    const t = (r.text ?? '').trim();
    return t && !/^[[(].*[\])]$/.test(t) ? t : null;
  }
}

export function resampleTo16k(chunks: Float32Array[], rate: number): Float32Array {
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const src = new Float32Array(n);
  let o = 0; for (const c of chunks) { src.set(c, o); o += c.length; }
  const ratio = rate / 16000;
  const out = new Float32Array(Math.floor(n / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio, xi = Math.floor(x), f = x - xi;
    // tiny box filter against aliasing
    let s = 0, k = 0;
    for (let j = Math.max(0, xi - 1); j <= Math.min(n - 1, xi + 1); j++) { s += src[j]; k++; }
    out[i] = (src[xi] ?? 0) * (1 - f) * 0.5 + (src[Math.min(n - 1, xi + 1)] ?? 0) * f * 0.5 + (s / k) * 0.5;
  }
  return out;
}
