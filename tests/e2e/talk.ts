/** Harness page code for voices and talking. The LLM here is a stand-in for Ollama; everything else is real. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { CAST, Voices, type VoiceStyle } from '../../src/voice/tts';
import { resampleTo16k } from '../../src/voice/listen';
import { objectToLife, ready, sleep } from './flows';
const app = () => (window as any).puffkin.app;
export const LINES = ['سلام! خوبی؟ من امروز خیلی خوشحالم که اومدی پیشم.', 'راستش من اصلاً با این حرفت موافق نیستم، بذار برات توضیح بدم.', 'دیروز از پنجره یه پرنده دیدم و دلم خواست منم پرواز کنم.'];

/** What is actually heard: samples at 16 kHz after playback speed. */
async function heard(v: Voices, text: string, st: VoiceStyle) {
  const a = await v.synthFa(text, st); if (!a) return null;
  return { pcm: resampleTo16k([a.pcm], a.rate * a.playback), synthMs: v.lastSynthMs };
}
function f0s(x: Float32Array): number[] {
  const out: number[] = [], W = 640;
  for (let i = 0; i + W * 2 < x.length; i += 240) {
    let e = 0; for (let k = 0; k < W; k++) e += x[i + k] ** 2; if (e / W < 4e-4) continue;
    let best = 0, lag = 0; const r: number[] = [];
    for (let L = 32; L < 270; L++) { let s = 0, b = 0; for (let k = 0; k < W; k++) { s += x[i + k] * x[i + k + L]; b += x[i + k + L] ** 2; } r[L] = s / Math.sqrt(e * b + 1e-9); if (r[L] > best) { best = r[L]; lag = L; } }
    if (best < 0.6) continue;
    for (let L = 33; L < lag; L++) if (r[L] > best * 0.9 && r[L] > r[L - 1] && r[L] > (r[L + 1] ?? 0)) { lag = L; break; }
    out.push(16000 / lag);
  }
  return out;
}
/** Long-term spectrum in 24 log bands (dB, level removed): the colour of a voice. */
function colour(x: Float32Array): number[] {
  const N = 512, B = 24, acc = new Float64Array(B); let n = 0;
  for (let i = 0; i + N < x.length; i += 800) {
    let e = 0; for (let k = 0; k < N; k++) e += x[i + k] ** 2; if (e / N < 4e-4) continue; n++;
    for (let b = 0; b < B; b++) { const f = 120 * Math.pow(6000 / 120, b / (B - 1)), w = (2 * Math.PI * f) / 16000; let c = 0, s = 0; for (let k = 0; k < N; k++) { const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / N); c += x[i + k] * h * Math.cos(w * k); s += x[i + k] * h * Math.sin(w * k); } acc[b] += c * c + s * s; }
  }
  const d = Array.from(acc, (v) => 10 * Math.log10(v / Math.max(1, n) + 1e-9)), m = d.reduce((a, b) => a + b, 0) / B;
  return d.map((v) => v - m);
}
const med = (a: number[]) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1] ?? 0; };

export async function voices(old = false) {
  const v = new Voices(); await v.initPiper();
  if (v.piperStatus !== 'ready') return { error: v.piperError };
  const cast: VoiceStyle[] = old ? [1.12, 1.24, 1.3, 1.16].map((p) => ({ fa: 'fa_IR-gyro-medium', size: Math.max(0.96, Math.min(1.1, 0.94 + (p - 1) * 0.35)), pace: 1.14 * Math.max(0.96, Math.min(1.1, 0.94 + (p - 1) * 0.35)) * 1.25, en: 0 })) : CAST.slice(0, 6).map((c, i) => ({ fa: c.fa, size: c.size, pace: c.pace, en: i }));
  const rows: any[] = [];
  for (const st of cast) {
    const f: number[] = [], cols: number[][] = []; let dur = 0, ms = 0; const rates: number[] = [];
    for (const t of LINES) {
      const h = await heard(v, t, st); if (!h) continue;
      // voiced time only: pauses don't count as slow speech
      let on = 0; for (let i = 0; i + 160 < h.pcm.length; i += 160) { let e = 0; for (let k = 0; k < 160; k++) e += h.pcm[i + k] ** 2; if (e / 160 > 6e-5) on++; }
      const syl = (t.match(/[اآوی]|[بپتثجچحخدذرزژسشصضطظعغفقکگلمنه](?=[^اآوی\u200c\s،.؟!])/g) ?? []).length * 0.62;
      rates.push(syl / (on * 0.01)); dur += h.pcm.length / 16000; ms += h.synthMs; f.push(...f0s(h.pcm)); cols.push(colour(h.pcm));
    }
    const m = med(f); const st12 = f.map((q) => 12 * Math.log2(q / m)).filter((q) => Math.abs(q) < 9);
    rows.push({ model: st.fa.slice(6, 10), size: st.size, f0: Math.round(m), liveliness: +Math.sqrt(st12.reduce((a, b) => a + b * b, 0) / st12.length).toFixed(2), rate: +(rates.reduce((a, b) => a + b, 0) / rates.length).toFixed(2), secs: +dur.toFixed(1), rtf: +(ms / 1000 / dur).toFixed(2), col: cols[0].map((_, k) => cols.reduce((a, c) => a + c[k], 0) / cols.length) });
  }
  let minDist = Infinity, pair = '';
  for (let i = 0; i < rows.length; i++) for (let j = 0; j < i; j++) {
    const semi = Math.abs(12 * Math.log2(rows[i].f0 / rows[j].f0));
    const db = Math.sqrt(rows[i].col.reduce((s: number, q: number, k: number) => s + (q - rows[j].col[k]) ** 2, 0) / 24);
    const d = Math.hypot(semi / 2, db / 2.5); // 1 = clearly noticeable
    if (d < minDist) { minDist = d; pair = `${rows[i].model}${rows[i].size}/${rows[j].model}${rows[j].size} ${semi.toFixed(1)}st ${db.toFixed(1)}dB`; }
  }
  rows.forEach((r) => delete r.col); v.dispose();
  return { rows, M: { voicesLoaded: v.faVoices.length || new Set(rows.map((r) => r.model)).size, minVoiceDistance: +minDist.toFixed(2), slowest: Math.min(...rows.map((r) => r.rate)), fastest: Math.max(...rows.map((r) => r.rate)), leastLively: Math.min(...rows.map((r) => r.liveliness)) }, pair };
}

/** Stand-in Ollama: answers like a careless small model (drifts into English now and then). */
function fakeOllama(log: { sys: string; user: string; json: boolean; out: string }[]) {
  const real = window.fetch; let n = 0;
  const FA = ['راستش خودم هم نمی‌دونم. تو چی فکر می‌کنی؟', 'داشتم به پنجره نگاه می‌کردم.', 'نه بابا، اصلاً این‌طور نیست!', 'یه فکری دارم ولی نمی‌گم.'];
  (window as any).fetch = async (u: any, o: any) => {
    const url = String(u?.url ?? u);
    if (!url.includes(':11434')) return real(u, o);
    if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'x-2B-GGUF:Q4_K_M', size: 1.3e9 }, { name: 'x-4B-GGUF:Q5_K_M', size: 3.2e9 }] }));
    if (url.endsWith('/api/generate')) return new Response('{}');
    const b = JSON.parse(o.body); n++;
    let out: string;
    if (b.format?.properties?.name) { const k = n; out = JSON.stringify({ name: `نام${k}`, character: `آدمِ شماره ${k} که عاشق سکوت است`, wish: 'دیدن دریا', talks: 'آرام', voice: CAST[k % CAST.length].key, loves: ['spin'] }); }
    else if (b.format?.properties?.do) out = JSON.stringify(n % 3 === 0 ? { do: 'talk_to_human', to: '', say: 'Hello human, what is up?' } : { do: n % 3 === 1 ? 'talk_to_friend' : 'talk_to_human', to: b.format.properties.to.enum[1] ?? '', say: FA[n % FA.length] });
    else if (b.format) out = JSON.stringify({ say: FA[n % FA.length], done: n % 3 === 0 });
    else out = n % 2 ? 'Sure, I would love to talk about that.' : FA[n % FA.length];
    log.push({ sys: b.messages[0].content, user: b.messages[b.messages.length - 1].content, json: !!b.format, out: (out.startsWith('{') ? JSON.parse(out).say ?? '' : out) });
    if (b.stream) return new Response(out.split(' ').map((w: string) => JSON.stringify({ message: { content: w + ' ' } })).join('\n') + '\n');
    return new Response(JSON.stringify({ message: { content: out } }));
  };
  return () => { window.fetch = real; };
}

/** Persian mode end to end: what is heard, thought and said; who decides. */
export async function persian() {
  await ready(); const a = app();
  const { setLang } = await import('../../src/ui/i18n'); setLang('fa');
  const log: any[] = []; const undo = fakeOllama(log);
  a.society.lang = 'en'; // the app must notice the switch by itself
  for (const k of ['mug', 'phone']) await objectToLife(k);
  a.listener.call = async (m: any) => { (window as any).__sttLang = m.language; return { text: 'سلام، حالت چطوره؟', lang: 'fa' }; };
  a.running = false;
  for (let i = 0; i < 260; i++) { a.advance(0.1); await sleep(40); }
  a.listener.recording = true; a.listener.spoke = true; a.listener.chunks = [new Float32Array(48000).fill(0.05)]; await a.listener.stop('persian');
  const c = a.creatures.find((q: any) => q.alive);
  const t0 = performance.now(); const answered = await a.society.userSaid('سلام، حالت چطوره؟', c, 'fa'); const ms = performance.now() - t0;
  undo(); setLang('en');
  const sp = a.society.spoken, outs = log.map((l) => l.out).join(' ');
  const notFa = (s: string) => /[A-Za-z]{3,}/.test(s.replace(/Puffkin|JSON|do:|to:|say:|name:|character:|wish:|talks:/g, ''));
  return {
    M: {
      spokenLines: sp.length, englishSpoken: sp.filter((s: any) => notFa(s.text)).length, englishPrompts: log.filter((l) => notFa(l.sys)).length,
      englishRejected: a.society.rejected, answered: answered ? 1 : 0, sttPersian: (window as any).__sttLang === 'persian' ? 1 : 0,
      modelIs4B: /4B/.test(a.llm.model) ? 1 : 0, unwrittenLines: sp.filter((s: any) => !outs.includes(s.text)).length,
      namedThemselves: new Set([...a.society.minds.values()].map((m: any) => m.soul.fa?.name).filter(Boolean)).size,
      distinctVoices: new Set([...a.society.minds.values()].map((m: any) => m.voice.fa + m.voice.size)).size,
    }, answerMs: Math.round(ms), spoken: sp.map((s: any) => s.text), sys: log[log.length - 1]?.sys, err: a.lastError,
  };
}
