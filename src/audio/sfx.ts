import { rand } from '../util/math';

/** Every sound is synthesised on the fly with WebAudio: no audio files, no network. */
export class Sfx {
  ctx: AudioContext;
  private master: GainNode;
  private noiseBuf: AudioBuffer;
  private inflateOsc?: OscillatorNode;
  private inflateGain?: GainNode;
  private inflateNoise?: GainNode;
  private inflateFilter?: BiquadFilterNode;
  muted = false;

  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.55;
    const comp = this.ctx.createDynamicsCompressor();
    this.master.connect(comp); comp.connect(this.ctx.destination);
    this.noiseBuf = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }

  resume() { if (this.ctx.state !== 'running') void this.ctx.resume(); }
  /** Where spoken lines go (same mix and mute as everything else). */
  get voiceOut(): AudioNode { return this.master; }

  // --- pastimes
  tick(hi = false) { this.tone('square', hi ? 2600 : 2100, hi ? 2600 : 2100, 0.018, 0.05); this.noise(0.012, 5000, 3, 0.06, 'highpass'); }
  shutter() { this.noise(0.03, 3000, 1, 0.25, 'highpass'); this.noise(0.05, 1800, 1.2, 0.18, 'bandpass', 0.06); }
  buzz() {
    if (this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 150;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 400;
    const g = this.ctx.createGain(); this.env(g, t, 0.01, 0.12, 0.42);
    o.connect(f).connect(g).connect(this.master); o.start(t); o.stop(t + 0.5);
  }
  slurp() { this.noise(0.35, 900, 3, 0.12, 'bandpass'); this.tone('sine', 300, 520, 0.3, 0.05); }
  keys() { for (let i = 0; i < 6; i++) this.noise(0.02, rand(2500, 4000), 4, 0.07, 'bandpass', i * rand(0.06, 0.1)); }
  quack(pitch = 1) {
    if (this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(520 * pitch, t); o.frequency.exponentialRampToValueAtTime(380 * pitch, t + 0.16);
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1300; f.Q.value = 3;
    const g = this.ctx.createGain(); this.env(g, t, 0.01, 0.3, 0.17);
    o.connect(f).connect(g).connect(this.master); o.start(t); o.stop(t + 0.2);
  }
  pageTurn() { this.noise(0.18, 2500, 0.6, 0.12, 'highpass'); }
  hup() { this.tone('triangle', 420, 640, 0.09, 0.08); }
  get now() { return this.ctx.currentTime; }
  setMuted(m: boolean) { this.muted = m; this.master.gain.value = m ? 0 : 0.55; }

  private env(g: GainNode, t: number, a: number, peak: number, r: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + r);
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, vol = 0.3, delay = 0) {
    const t = this.now + delay;
    const o = this.ctx.createOscillator(); const g = this.ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    this.env(g, t, 0.008, vol, dur);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.05);
  }

  private noise(dur: number, freq: number, q: number, vol: number, type: BiquadFilterType = 'bandpass', delay = 0) {
    const t = this.now + delay;
    const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = this.ctx.createGain(); this.env(g, t, 0.004, vol, dur);
    s.connect(f); f.connect(g); g.connect(this.master); s.start(t, rand(0, 0.5)); s.stop(t + dur + 0.05);
  }

  /** Continuous balloon-inflation hiss + rising whistle; call every frame while inflating. */
  inflating(level: number, blowing: number) {
    if (!this.inflateOsc) {
      const o = this.ctx.createOscillator(); o.type = 'sine';
      const g = this.ctx.createGain(); g.gain.value = 0;
      o.connect(g); g.connect(this.master); o.start();
      const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true;
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.5;
      const ng = this.ctx.createGain(); ng.gain.value = 0;
      s.connect(f); f.connect(ng); ng.connect(this.master); s.start();
      this.inflateOsc = o; this.inflateGain = g; this.inflateNoise = ng; this.inflateFilter = f;
    }
    const t = this.now;
    this.inflateOsc.frequency.setTargetAtTime(180 + level * 520, t, 0.05);
    this.inflateGain!.gain.setTargetAtTime(blowing * 0.08, t, 0.05);
    this.inflateNoise!.gain.setTargetAtTime(blowing * 0.22, t, 0.05);
    this.inflateFilter!.frequency.setTargetAtTime(500 + level * 1800, t, 0.05);
  }
  stopInflating() {
    if (!this.inflateGain) return;
    this.inflateGain.gain.setTargetAtTime(0, this.now, 0.03);
    this.inflateNoise!.gain.setTargetAtTime(0, this.now, 0.03);
  }

  pop() { this.noise(0.18, 1800, 0.7, 0.9, 'highpass'); this.tone('sine', 160, 40, 0.25, 0.5); }
  wake() { [523, 659, 784, 1047].forEach((f, i) => this.tone('triangle', f, f * 1.01, 0.18, 0.18, i * 0.07)); }
  boing(size = 1) { const f = 420 / Math.sqrt(size); this.tone('sine', f, f * 0.45, 0.35, 0.28); }
  thud(v: number) { this.noise(0.12, 220, 1.2, Math.min(0.6, 0.12 + v * 0.05), 'lowpass'); }
  squeak() { this.tone('square', 900, 1700, 0.09, 0.07); this.tone('sine', 1200, 2200, 0.1, 0.12); }
  whoosh(v: number) { this.noise(0.35, 700 + v * 60, 0.8, Math.min(0.35, v * 0.03)); }
  snip() { this.noise(0.05, 4000, 2, 0.3, 'highpass'); this.noise(0.05, 5000, 2, 0.25, 'highpass', 0.07); }
  sparkle() { for (let i = 0; i < 5; i++) this.tone('sine', 1500 + i * 300, 2400 + i * 300, 0.12, 0.05, i * 0.04); }
  splat() { this.noise(0.25, 400, 0.8, 0.4, 'lowpass'); this.tone('sine', 300, 60, 0.2, 0.2); }
  coin() { this.tone('square', 988, 988, 0.07, 0.08); this.tone('square', 1319, 1319, 0.25, 0.08, 0.07); }
  step() { this.noise(0.03, 2500, 3, 0.04); }

  // ---------- light blade ----------
  private hums = new Map<number, { o1: OscillatorNode; o2: OscillatorNode; g: GainNode; f: BiquadFilterNode }>();

  ignite() {
    this.noise(0.35, 1200, 0.6, 0.35, 'bandpass');
    const t = this.now;
    const o = this.ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(40, t); o.frequency.exponentialRampToValueAtTime(110, t + 0.25);
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    const g = this.ctx.createGain(); this.env(g, t, 0.02, 0.35, 0.35);
    o.connect(f); f.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.45);
  }
  retract() { this.tone('sawtooth', 140, 35, 0.3, 0.2); this.noise(0.25, 700, 0.7, 0.2, 'bandpass'); }

  /** Continuous hum per blade; louder and higher while swinging. */
  hum(slot: number, level: number, speed: number, pitch = 1) {
    let h = this.hums.get(slot);
    if (!h) {
      const o1 = this.ctx.createOscillator(), o2 = this.ctx.createOscillator();
      o1.type = 'sawtooth'; o2.type = 'sawtooth'; o1.frequency.value = 88; o2.frequency.value = 90.5;
      const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 500; f.Q.value = 4;
      const g = this.ctx.createGain(); g.gain.value = 0;
      o1.connect(f); o2.connect(f); f.connect(g); g.connect(this.master);
      o1.start(); o2.start();
      h = { o1, o2, g, f };
      this.hums.set(slot, h);
    }
    const t = this.now;
    const s = Math.min(1, speed / 2500);
    h.g.gain.setTargetAtTime(level * (0.07 + s * 0.16), t, 0.03);
    h.f.frequency.setTargetAtTime((420 + s * 1600) * pitch, t, 0.03);
    h.o1.frequency.setTargetAtTime((88 + s * 30) * pitch, t, 0.05);
    h.o2.frequency.setTargetAtTime((90.5 + s * 34) * pitch, t, 0.05);
  }
  swoosh(speed: number) { this.noise(0.22, 500 + Math.min(1, speed / 3000) * 900, 1.4, Math.min(0.3, speed / 9000)); }
  sizzle() { this.noise(0.12, 3500, 1.5, 0.12, 'highpass'); }

  /** Ceramic shatter: a crack, a body thud, and a spray of glassy pings. `p` < 1 = slow motion. */
  shatter(p = 1) {
    this.noise(0.08 / p, 3000 * p, 0.8, 0.8, 'highpass');
    this.tone('sine', 180 * p, 45 * p, 0.4 / p, 0.55);
    for (let i = 0; i < 9; i++) this.tone('sine', rand(1800, 4200) * p, rand(1500, 4000) * p, rand(0.08, 0.25) / p, rand(0.03, 0.08), rand(0, 0.35) / p);
  }
  clink(v: number, p = 1) { this.tone('sine', rand(2200, 4200) * p, rand(2000, 3800) * p, 0.07 / p, Math.min(0.08, v * 0.012)); }

  /** Entering bullet time: a deep boom and a falling whoosh. */
  slowmoIn() {
    this.tone('sine', 90, 28, 1.2, 0.6);
    this.noise(0.9, 400, 0.6, 0.25, 'lowpass');
  }
  slowmoOut() { this.noise(0.35, 900, 0.7, 0.15, 'bandpass'); this.tone('sine', 40, 120, 0.35, 0.2); }

  /** Creature voice: two formant filters over a buzzy source; pitch rises for small creatures. */
  chirp(size = 1, mood: 'happy' | 'scared' | 'giggle' | 'hello' | 'dizzy' | 'ouch' | 'angry' | 'thanks' = 'happy', pitch = 1) {
    const base = (520 / Math.pow(size, 0.6)) * pitch;
    // per mood: syllables, gap, pitch factor, pitch bend, syllable length
    const P: Record<string, [number, number, number, number, number]> = {
      happy: [2, 0.13, 1, 0, 0.16], hello: [2, 0.13, 1, 0, 0.16], giggle: [4, 0.08, 1.1, 0, 0.12],
      scared: [2, 0.13, 1.6, 1.5, 0.16], dizzy: [3, 0.14, 0.8, 0.6, 0.18],
      ouch: [1, 0.2, 2.0, 0.45, 0.42],     // a long falling "AAAH"
      angry: [3, 0.11, 0.55, 0.9, 0.14],   // low, harsh grumbling
      thanks: [2, 0.15, 1.15, 1.35, 0.17], // two rising notes
    };
    const [syll, gap, fac, bendFix, len] = P[mood] ?? P.happy;
    for (let i = 0; i < syll; i++) {
      const t = this.now + i * gap;
      const o = this.ctx.createOscillator(); o.type = mood === 'angry' ? 'square' : 'sawtooth';
      const f0 = base * fac * rand(0.9, 1.2);
      o.frequency.setValueAtTime(f0, t);
      const bend = bendFix || (mood === 'hello' ? (i ? 1.3 : 0.9) : rand(0.8, 1.4));
      o.frequency.exponentialRampToValueAtTime(f0 * bend, t + len * 0.8);
      if (mood === 'angry') { // rough tremolo
        const lfo = this.ctx.createOscillator(); lfo.frequency.value = 38;
        const lg = this.ctx.createGain(); lg.gain.value = f0 * 0.08;
        lfo.connect(lg); lg.connect(o.frequency); lfo.start(t); lfo.stop(t + len + 0.05);
      }
      const f1 = this.ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.Q.value = 6; f1.frequency.value = mood === 'ouch' ? 1000 : rand(600, 900);
      const f2 = this.ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.Q.value = 8; f2.frequency.value = rand(1500, 2600);
      const g = this.ctx.createGain(); this.env(g, t, 0.01, mood === 'ouch' ? 0.75 : 0.5, len - 0.05);
      o.connect(f1); o.connect(f2); f1.connect(g); f2.connect(g); g.connect(this.master);
      o.start(t); o.stop(t + len + 0.05);
    }
  }

  /** Creature-language babble while a line is "spoken" without a matching system voice. */
  babble(size: number, seconds: number, pitch = 1) {
    const n = Math.max(2, Math.round(seconds / 0.17));
    for (let i = 0; i < n; i++) {
      const t = this.now + i * 0.17 + rand(-0.02, 0.03);
      const o = this.ctx.createOscillator(); o.type = 'triangle';
      const f0 = (420 / Math.pow(size, 0.5)) * pitch * rand(0.85, 1.3);
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f0 * rand(0.8, 1.35), t + 0.1);
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 5; f.frequency.value = rand(700, 1600);
      const g = this.ctx.createGain(); this.env(g, t, 0.01, 0.32, 0.11);
      o.connect(f); f.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.16);
    }
  }}
