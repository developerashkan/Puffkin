/**
 * Quality harness: measures what the user sees and hears, so each round of work can be scored
 * against the last. Run on the demo page (http://127.0.0.1:5180/?demo):
 *   const q = await import('/tests/e2e/quality.ts'); await q.runQuality()
 *
 * - texture   streaks / halo at the rim, sensor noise, a finger pointing at the object leaking
 *             into the skin (compared with the raw camera pixels the old pipeline used)
 * - identity  what each object is recognised as, and whether its 3D form matches (cylinder mug,
 *             flat phone/book, disc watch)
 * - voice     Persian neural voice: synthesis time, and intelligibility by round-trip through
 *             Whisper; English system voices never pick a singing novelty voice
 * - life      do creatures roam and do their own pastimes, with and without the human around
 * - talk      the reply flow: "Thinking…", no transcript on screen, a "…" over the creature,
 *             reply latency
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { resampleTo16k } from '../../src/voice/listen';
import { rankVoices, Voices } from '../../src/voice/tts';
import { objectToLife, ready, sleep } from './flows';

const P = () => (window as any).puffkin;
const app = () => P().app;
const SKIN: [number, number, number] = [224, 172, 138];

// ---------------- texture ----------------

/** Paint a pointing finger onto a copy of the frame, reaching into the object from the top right. */
function paintFinger(src: HTMLCanvasElement, toy: { x: number; y: number }, reach: number) {
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const g = c.getContext('2d')!;
  g.drawImage(src, 0, 0);
  const B = { x: toy.x + reach * 0.15, y: toy.y + reach * 0.35 }; // fingertip, on the object
  const A = { x: toy.x + reach * 1.6, y: toy.y - reach * 0.9 };   // knuckle, outside
  const grad = g.createLinearGradient(A.x, A.y - 12, A.x, A.y + 12);
  grad.addColorStop(0, '#c98e6e'); grad.addColorStop(0.5, `rgb(${SKIN.join(',')})`); grad.addColorStop(1, '#b97f60');
  g.strokeStyle = grad; g.lineWidth = 22; g.lineCap = 'round';
  g.beginPath(); g.moveTo(A.x, A.y); g.lineTo(B.x, B.y); g.stroke();
  g.strokeStyle = `rgb(${SKIN.join(',')})`; g.lineWidth = 18;
  g.beginPath(); g.moveTo(A.x, A.y); g.lineTo(B.x, B.y); g.stroke();
  // 21 landmarks of that pointing hand (normalised raw coords): index finger along the stroke
  const ux = (B.x - A.x), uy = (B.y - A.y), L = Math.hypot(ux, uy), dx = ux / L, dy = uy / L;
  const at = (k: number, side = 0) => ({ x: (A.x + dx * k - dy * side) / src.width, y: (A.y + dy * k + dx * side) / src.height });
  const lm = [
    at(-70, 0), at(-55, -20), at(-40, -28), at(-25, -30), at(-15, -30), // wrist, thumb
    at(0, 0), at(L / 3, 0), at((2 * L) / 3, 0), at(L, 0),                // index
    at(-8, 14), at(-2, 16), at(-12, 16), at(-20, 14),                    // curled middle
    at(-14, 26), at(-8, 28), at(-18, 28), at(-26, 26),                   // ring
    at(-22, 36), at(-16, 38), at(-24, 38), at(-30, 36),                  // pinky
  ];
  return { canvas: c, lm, stroke: { A, B, w: 22 } };
}

function edgeDistance(alpha: Uint8ClampedArray, w: number, h: number, max = 8) {
  const d = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = alpha[i * 4 + 3] ? 255 : 0;
  for (let k = 1; k <= max; k++) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (d[i] !== 255) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || d[i - 1] === k - 1 || d[i + 1] === k - 1 || d[i - w] === k - 1 || d[i + w] === k - 1) d[i] = k;
    }
  }
  return d;
}

/** Rim streak contrast, interior noise and skin leak of an RGBA crop, given the object mask. */
function surfaceStats(rgba: Uint8ClampedArray, dist: Uint8Array, w: number, h: number, inStroke?: (x: number, y: number) => boolean, objCol: number[] = [128, 128, 128]) {
  const lum = (i: number) => 0.3 * rgba[i * 4] + 0.59 * rgba[i * 4 + 1] + 0.11 * rgba[i * 4 + 2];
  let rimG = 0, rimN = 0, inG = 0, inN = 0, noise = 0, noiseN = 0, leak = 0, strokeN = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, d = dist[i];
    if (!d) continue;
    let g = 0;
    for (let c = 0; c < 3; c++) g += Math.abs(rgba[(i + 1) * 4 + c] - rgba[(i - 1) * 4 + c]) + Math.abs(rgba[(i + w) * 4 + c] - rgba[(i - w) * 4 + c]);
    g /= 6;
    if (d <= 3) { rimG += g; rimN++; } else if (d >= 6) {
      inG += g; inN++;
      let s = 0, s2 = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const v = lum(i + dy * w + dx); s += v; s2 += v * v; }
      noise += Math.sqrt(Math.max(0, s2 / 9 - (s / 9) ** 2)); noiseN++;
    }
    if (inStroke?.(x, y)) {
      strokeN++;
      // skin-coloured, and clearly more like skin than like the object itself
      const e = Math.hypot(rgba[i * 4] - SKIN[0], rgba[i * 4 + 1] - SKIN[1], rgba[i * 4 + 2] - SKIN[2]);
      const eo = Math.hypot(rgba[i * 4] - objCol[0], rgba[i * 4 + 1] - objCol[1], rgba[i * 4 + 2] - objCol[2]);
      if (e < 30 && e < eo * 0.6) leak++;
    }
  }
  return {
    rimContrast: +(rimG / Math.max(1, rimN) / Math.max(0.5, inG / Math.max(1, inN))).toFixed(2),
    rimGrad: +(rimG / Math.max(1, rimN)).toFixed(1),
    noise: +(noise / Math.max(1, noiseN)).toFixed(2),
    skinLeak: strokeN ? +(leak / strokeN).toFixed(3) : 0,
    strokePx: strokeN,
  };
}

/** Build one toy through the real worker pipeline (optionally with a finger over it) and score the surface. */
export async function texture(kind: string, finger = true) {
  const a = app();
  const toy = a.source.toys.find((t: any) => t.kind === kind);
  const src: HTMLCanvasElement = a.source.el;
  const f = finger ? paintFinger(src, toy, 60) : null;
  const frame = f ? f.canvas : src;
  const hands = f ? [{ lm: f.lm, pointing: true }] : [];
  const t0 = performance.now();
  const p = await a.vision.build(frame, { x: toy.x / src.width, y: toy.y / src.height }, hands, a.rawToWorld(), a.stage.holeScale, false);
  const ms = Math.round(performance.now() - t0);
  if (!p.ok) return { ok: false, kind, reason: p.reason };
  const { w, h } = p.tex;
  const dist = edgeDistance(p.thumb.data, w, h);
  const inStroke = f ? (x: number, y: number) => {
    const X = x + p.tex.x0, Y = y + p.tex.y0, { A, B } = f.stroke;
    const vx = B.x - A.x, vy = B.y - A.y, t = Math.max(0, Math.min(1, ((X - A.x) * vx + (Y - A.y) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(X - A.x - t * vx, Y - A.y - t * vy) < 7;
  } : undefined;
  const objCol = p.color.map((v: number) => v * 255);
  const out = surfaceStats(p.tex.data, dist, w, h, inStroke, objCol);
  // the raw camera pixels over the same footprint = what the old texture showed
  const raw = frame.getContext('2d')!.getImageData(p.tex.x0, p.tex.y0, w, h).data;
  const before = surfaceStats(raw, dist, w, h, inStroke, objCol);
  // did the finger become part of the body's shape? (compare with the object built without it)
  let shapeLeak = 0;
  if (f) {
    const p0 = await a.vision.build(src, { x: toy.x / src.width, y: toy.y / src.height }, [], a.rawToWorld(), a.stage.holeScale, false);
    if (p0.ok) {
      let extra = 0, n = 0;
      const in0 = (X: number, Y: number) => { const x = X - p0.tex.x0, y = Y - p0.tex.y0; return x >= 0 && y >= 0 && x < p0.tex.w && y < p0.tex.h && p0.thumb.data[(y * p0.tex.w + x) * 4 + 3] > 0; };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!inStroke!(x, y)) continue;
        n++;
        if (p.thumb.data[(y * w + x) * 4 + 3] > 0 && !in0(x + p.tex.x0, y + p.tex.y0)) extra++;
      }
      shapeLeak = +(extra / Math.max(1, n)).toFixed(3);
    }
  }
  return { ok: true, kind, ms, label: p.label, shape: p.shape, quality: p.quality, shapeLeak, after: out, rawPixels: before };
}

// ---------------- identity / shape ----------------

function shapeStats(body: any) {
  const pos: Float32Array = body.positions;
  let maxZ = 0, n = 0, high = 0;
  for (let i = 2; i < pos.length; i += 3) if (pos[i] > maxZ) maxZ = pos[i];
  for (let i = 2; i < pos.length; i += 3) if (pos[i] > 0) { n++; if (pos[i] > maxZ * 0.85) high++; }
  const b = body.bounds, halfW = (b.maxX - b.minX) / 2;
  // cylinder test: at mid height, does depth follow a circle across the width?
  const midY = (b.minY + b.maxY) / 2, band = (b.maxY - b.minY) * 0.08;
  let err = 0, m = 0;
  for (let i = 0; i < pos.length; i += 3) {
    if (pos[i + 2] <= 0 || Math.abs(pos[i + 1] - midY) > band) continue;
    const u = (pos[i] - (b.minX + b.maxX) / 2) / halfW;
    if (Math.abs(u) > 0.95) continue;
    err += Math.abs(pos[i + 2] / maxZ - Math.sqrt(Math.max(0, 1 - u * u))); m++;
  }
  return { depthToHalfWidth: +(maxZ / halfW).toFixed(2), flatTop: +(high / Math.max(1, n)).toFixed(2), circleErr: +(err / Math.max(1, m)).toFixed(2) };
}

export async function identity() {
  const a = app();
  const out: Record<string, unknown> = {};
  for (const t of a.source.toys) {
    const p = await a.vision.build(a.source.el, { x: t.x / 1280, y: t.y / 720 }, [], a.rawToWorld(), a.stage.holeScale, false);
    out[t.kind] = p.ok ? { label: p.label ?? '(none)', shape: p.shape, ...shapeStats(p.body) } : { fail: p.reason };
  }
  const expect: Record<string, string> = { mug: 'cylinder', phone: 'slab', watch: 'disc', books: 'slab', apple: 'round' };
  const hits = Object.entries(expect).filter(([k, s]) => (out[k] as any)?.shape === s).map(([k]) => k);
  return { ok: hits.length >= 4, matched: hits, toys: out };
}

// ---------------- voice ----------------

const FA_LINES = [
  'سلام! من یه لیوان قهوه‌ام، امروز خیلی خوشحالم.',
  'ساعت دقیقا سه و ربعه، دیر نکنی!',
  'باتریم داره تموم میشه، منو شارژ کن لطفا.',
];
const norm = (s: string) => s.replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[^؀-ۿa-z0-9]/gi, '').replace(/[ًٌٍَُِّْ]/g, '');
function cer(ref: string, hyp: string) {
  const a = norm(ref), b = norm(hyp);
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length] / Math.max(1, a.length);
}

/** Persian neural voices: speed and intelligibility (synthesise → Whisper → character error rate). */
export async function persianVoice(names = ['fa_IR-gyro-medium', 'fa_IR-amir-medium', 'fa_IR-reza_ibrahim-medium', 'fa_IR-ganji-medium'], speed = 1.12) {
  const a = app();
  for (let i = 0; i < 200 && a.listener.status !== 'ready'; i++) await sleep(300);
  const res: Record<string, unknown> = {};
  for (const name of names) {
    const v = new Voices();
    await v.initPiper(name);
    if (v.piperStatus !== 'ready') { res[name] = { error: v.piperError }; v.dispose(); continue; }
    let ms = 0, audioS = 0, err = 0;
    const heard: string[] = [];
    for (const line of FA_LINES) {
      const s = await v.synthFa(line, speed);
      if (!s) continue;
      ms += v.lastSynthMs; audioS += s.pcm.length / s.rate;
      const pcm = resampleTo16k([s.pcm], s.rate);
      const r = await a.listener.call({ type: 'transcribe', audio: pcm, language: 'persian' }, [pcm.buffer]);
      heard.push(String(r.text ?? ''));
      err += cer(line, String(r.text ?? ''));
    }
    v.dispose(); // each test voice is its own worker with its own threads: never leave one running
    res[name] = { cer: +(err / FA_LINES.length).toFixed(3), synthMsPerLine: Math.round(ms / FA_LINES.length), realtimeFactor: +(ms / 1000 / Math.max(0.01, audioS)).toFixed(2), secondsPerLine: +(audioS / FA_LINES.length).toFixed(2), heard };
  }
  return res;
}

/** English system voices: a Mac-like voice list never yields a singing novelty voice. */
export function englishVoicePick() {
  const mac = ['Bells', 'Cellos', 'Good News', 'Pipe Organ', 'Bad News', 'Bubbles', 'Zarvox', 'Samantha', 'Daniel', 'Karen', 'Fred', 'Albert', 'Jester', 'Trinoids', 'Superstar']
    .map((name) => ({ name, lang: 'en-US', localService: true }));
  const ranked = rankVoices(mac, 'en').map((v) => v.name);
  const real = (speechSynthesis?.getVoices() ?? []).filter((v) => v.localService);
  return { ok: ranked.length > 0 && ['Samantha', 'Daniel', 'Karen'].includes(ranked[0]) && !ranked.some((n) => /bells|cellos|news|organ|bubbles|zarvox|fred|albert|jester|trinoids|superstar/i.test(n)), ranked, thisMachine: rankVoices(real, 'en').slice(0, 3).map((v) => v.name) };
}

// ---------------- life ----------------

/** Do creatures get around and do their own thing? (game time; hands away and hands present) */
export async function life(seconds = 40, withHand = false) {
  const a = app();
  const cs = a.creatures.filter((c: any) => c.alive && c.rb && !c.piece);
  if (withHand) a.sim.set(0, { x: 40, y: 80, pose: 'open', size: 80, angle: 0, cursor: true }); else { a.sim.set(0, null); a.sim.set(1, null); }
  const start = cs.map((c: any) => c.walked);
  const hobbies = new Map<number, Set<string>>();
  const visited = new Map<number, Set<string>>();
  let still = 0, samples = 0;
  for (let k = 0; k < seconds * 5; k++) {
    a.advance(0.2); await sleep(0);
    for (const c of cs) {
      if (c.hobby) { if (!hobbies.has(c.id)) hobbies.set(c.id, new Set()); hobbies.get(c.id)!.add(c.hobby); }
      const cell = `${Math.round(c.root.position.x / 0.8)},${Math.round(c.root.position.z / 0.8)}`;
      if (!visited.has(c.id)) visited.set(c.id, new Set()); visited.get(c.id)!.add(cell);
      const v = c.rb.linvel(); samples++; if (Math.hypot(v.x, v.z) < 0.05 && !c.hobby && c.emote.kind === 'none') still++;
    }
  }
  a.sim.set(0, null);
  const per = cs.map((c: any, i: number) => ({ name: c.name, kind: c.identity.kind, walked: +(c.walked - start[i]).toFixed(1), places: visited.get(c.id)?.size ?? 0, hobbies: [...(hobbies.get(c.id) ?? [])] }));
  const ok = per.every((p: any) => p.walked > seconds * 0.12 && p.places >= 3 && p.hobbies.length >= 1);
  return { ok, withHand, idleShare: +(still / Math.max(1, samples)).toFixed(2), per };
}

// ---------------- talk ----------------

/** Talking: Thinking…, nothing of what you said on screen, a "…" over the creature, quick reply. */
export async function talk() {
  const a = app();
  if (!a.creatures.some((c: any) => c.alive && c.rb && !c.piece)) await objectToLife('mug');
  for (let i = 0; i < 200 && a.listener.status !== 'ready'; i++) await sleep(300);
  const real = { status: a.llm.status, model: a.llm.model, chat: a.llm.chat, stop: a.listener.stop, micOn: a.mic.enabled, micSrc: a.mic.source, start: a.listener.start };
  let sawThinkingDots = false;
  a.llm.status = 'ok'; a.llm.model = 'test';
  a.llm.chat = async () => { sawThinkingDots = a.society.thinking.size > 0; await sleep(300); return 'Hello! I am busy sipping coffee.'; };
  // the fixture sentence instead of the microphone
  const buf = await (await fetch('/tests/fixtures/hello-mug.wav')).arrayBuffer();
  const audio = await new OfflineAudioContext(1, 16000 * 5, 16000).decodeAudioData(buf);
  a.listener.start = () => { a.listener.recording = true; };
  a.listener.stop = async () => {
    a.listener.recording = false;
    const pcm = new Float32Array(audio.getChannelData(0));
    const r = await a.listener.call({ type: 'transcribe', audio: pcm, language: 'auto', fallback: 'english' }, [pcm.buffer]);
    a.listener.lastLang = r.lang === 'fa' ? 'fa' : 'en';
    return String(r.text ?? '').trim() || null;
  };
  a.mic.enabled = true; a.mic.source = a.mic.source ?? ({} as any);
  const toasts: string[] = [];
  const realToast = a.hud.toast.bind(a.hud);
  a.hud.toast = (s: string, d?: number) => { toasts.push(s); realToast(s, d); };
  try {
    const t0 = performance.now();
    await a.talk(true);
    await a.talk(false);
    const total = Math.round(performance.now() - t0);
    const shownWords = toasts.some((s) => /little mug|building/i.test(s));
    const spoke = a.society.spoken[a.society.spoken.length - 1];
    return {
      ok: !shownWords && toasts.includes('Thinking…') && sawThinkingDots && !!spoke,
      toasts, transcriptShown: shownWords, thinkingDots: sawThinkingDots,
      sttMs: Math.round(a.lastSttMs), replyMs: Math.round(a.society.lastReplyMs), totalMs: total, lastLine: spoke?.text,
    };
  } finally {
    a.llm.status = real.status; a.llm.model = real.model; a.llm.chat = real.chat; a.listener.stop = real.stop; a.listener.start = real.start; a.mic.enabled = real.micOn; a.mic.source = real.micSrc;
    a.hud.toast = realToast;
  }
}

export async function runQuality(opts: { voices?: boolean } = {}) {
  const r: Record<string, unknown> = {};
  r.ready = await ready();
  r.isolated = (self as any).crossOriginIsolated;
  r.texture = {} as Record<string, unknown>;
  for (const k of ['mug', 'phone', 'watch', 'duck', 'books']) (r.texture as any)[k] = await texture(k);
  r.identity = await identity();
  r.englishVoice = englishVoicePick();
  if (opts.voices !== false) r.persianVoice = await persianVoice(['fa_IR-gyro-medium']);
  for (const k of ['mug', 'phone', 'watch']) if (!app().creatures.some((c: any) => c.identity?.kind === k)) await objectToLife(k);
  r.lifeAlone = await life(40, false);
  r.lifeWithHand = await life(30, true);
  r.talk = await talk();
  r.lastError = P().state().lastError;
  return r;
}
