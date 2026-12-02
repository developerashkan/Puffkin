/**
 * Quality harness: measures what the user sees and hears, so each round of work can be scored
 * against the last. Run on the demo page (http://127.0.0.1:5180/?demo):
 *   const q = await import('/tests/e2e/quality.ts'); await q.runQuality()
 *
 * - texture   streaks / halo at the rim, sensor noise, a finger pointing at the object leaking
 *             into the skin (compared with the raw camera pixels the old pipeline used)
 * - identity  what each object is recognised as, and whether its 3D form matches (cylinder mug,
 *             flat phone/book, disc watch)
 * Voices and talking: harness/talk.mjs. The 3D minis: harness/avatar.mjs.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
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

export async function runQuality() {
  const r: Record<string, unknown> = {};
  r.ready = await ready();
  r.isolated = (self as any).crossOriginIsolated;
  r.texture = {} as Record<string, unknown>;
  for (const k of ['mug', 'phone', 'watch', 'duck', 'books']) (r.texture as any)[k] = await texture(k);
  r.identity = await identity();
  for (const k of ['mug', 'phone', 'watch']) if (!app().creatures.some((c: any) => c.identity?.kind === k)) await objectToLife(k);
  r.lifeAlone = await life(40, false);
  r.lifeWithHand = await life(30, true);
  r.lastError = P().state().lastError;
  return r;
}
