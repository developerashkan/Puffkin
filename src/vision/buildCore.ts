import type { V2 } from '../util/math';
import { buildBody, type BodyData } from '../creature/body';
import { carveHoles, dilate, downscale, erode, fillHoles, keepComponent, maskToShape, polygonArea, threshold, type BinMask } from '../creature/contour';
import { identityOf } from '../creature/identity';

/**
 * What the outline alone says about the object: a side handle hole → a mug; a clean rectangle →
 * a flat slab (upright = phone, lying wide = book); a near-circle → round; a tall, straight-sided
 * outline → a cylinder (bottle, cup). Used when the classifier is unsure.
 */
export function outlineShape(outer: V2[], holes: V2[][]): { shape: 'cylinder' | 'slab' | 'disc' | 'round' | 'blob'; hint?: string; rect: number; circ: number } {
  const area = Math.abs(polygonArea(outer));
  let per = 0;
  for (let i = 0; i < outer.length; i++) { const a = outer[i], b = outer[(i + 1) % outer.length]; per += Math.hypot(b.x - a.x, b.y - a.y); }
  const circ = (4 * Math.PI * area) / Math.max(1e-6, per * per);
  // tightest rotated rectangle (outline is resampled, so a sweep of angles is cheap)
  let best = { a: Infinity, w: 1, h: 1, ang: 0 };
  for (let deg = 0; deg < 90; deg += 3) {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of outer) { const u = p.x * c + p.y * s, v = -p.x * s + p.y * c; x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
    const A = (x1 - x0) * (y1 - y0);
    if (A < best.a) best = { a: A, w: x1 - x0, h: y1 - y0, ang: deg };
  }
  const rect = area / best.a;
  // which way is "up" for the rectangle: angles near 0/90 keep the frame's axes
  const portrait = best.ang < 45 ? best.h > best.w : best.w > best.h;
  const aspect = Math.max(best.w, best.h) / Math.min(best.w, best.h);
  let bx0 = Infinity, bx1 = -Infinity;
  for (const p of outer) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); }
  const sideHole = holes.some((h) => {
    const ha = Math.abs(polygonArea(h));
    const cx = h.reduce((s, p) => s + p.x, 0) / h.length;
    const u = (cx - bx0) / Math.max(1e-6, bx1 - bx0);
    return ha > area * 0.02 && (u < 0.3 || u > 0.7);
  });
  if (sideHole) return { shape: 'cylinder', hint: 'coffee mug', rect, circ };
  if (rect > 0.87 && aspect > 1.45) return { shape: 'slab', hint: portrait ? 'cellular telephone' : 'book jacket', rect, circ };
  if (rect > 0.87) return { shape: 'slab', rect, circ };
  if (circ > 0.8) return { shape: 'round', rect, circ };
  if (rect > 0.78 && portrait && aspect > 1.3) return { shape: 'cylinder', rect, circ };
  return { shape: 'blob', rect, circ };
}

/** Rounded rectangle around a nearly rectangular outline (same number of points), or null. */
export function fitRect(outer: V2[]): V2[] | null {
  const area = Math.abs(polygonArea(outer));
  let best: { a: number; c: number; s: number; x0: number; x1: number; y0: number; y1: number } | null = null;
  for (let deg = 0; deg < 90; deg += 1) {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
    const us = outer.map((p) => p.x * c + p.y * s).sort((a, b) => a - b), vs = outer.map((p) => -p.x * s + p.y * c).sort((a, b) => a - b);
    const n = us.length, k = Math.floor(n * 0.03); // a few stray points don't move a side
    const x0 = us[k], x1 = us[n - 1 - k], y0 = vs[k], y1 = vs[n - 1 - k], A = (x1 - x0) * (y1 - y0);
    if (!best || A < best.a) best = { a: A, c, s, x0, x1, y0, y1 };
  }
  if (!best || area / best.a < 0.86 || area / best.a > 1.12) return null;
  const w = best.x1 - best.x0, h = best.y1 - best.y0, r = Math.min(w, h) * 0.1;
  const path: V2[] = [];
  const corner = (cx: number, cy: number, a0: number) => { for (let k = 0; k <= 6; k++) { const a = a0 + ((k / 6) * Math.PI) / 2; path.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r }); } };
  corner(best.x1 - r, best.y1 - r, 0); corner(best.x0 + r, best.y1 - r, Math.PI / 2); corner(best.x0 + r, best.y0 + r, Math.PI); corner(best.x1 - r, best.y0 + r, -Math.PI / 2);
  let L = 0; const seg = path.map((p, i) => { const q = path[(i + 1) % path.length], l = Math.hypot(q.x - p.x, q.y - p.y); L += l; return l; });
  const out: V2[] = []; let i = 0, acc = 0;
  for (let k = 0; k < outer.length; k++) {
    const t = (k / outer.length) * L;
    while (acc + seg[i] < t) { acc += seg[i]; i = (i + 1) % path.length; }
    const f = (t - acc) / Math.max(1e-6, seg[i]), p = path[i], q = path[(i + 1) % path.length];
    const u = p.x + (q.x - p.x) * f, v = p.y + (q.y - p.y) * f;
    out.push({ x: u * best.c - v * best.s, y: u * best.s + v * best.c });
  }
  return Math.sign(polygonArea(out)) === Math.sign(polygonArea(outer)) ? out : out.reverse();
}

/** Even-odd fill of closed loops (raw px) into a crop-sized mask. */
export function rasterLoops(loops: V2[][], x0: number, y0: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const xs: number[] = [];
  for (let y = 0; y < h; y++) {
    const py = y0 + y + 0.5;
    xs.length = 0;
    for (const l of loops) for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
      const a = l[i], b = l[j];
      if ((a.y > py) !== (b.y > py)) xs.push(a.x + ((py - a.y) / (b.y - a.y)) * (b.x - a.x) - x0);
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const s = Math.max(0, Math.ceil(xs[k] - 0.5)), e = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = s; x <= e; x++) out[y * w + x] = 1;
    }
  }
  return out;
}

const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17], [0, 9], [0, 13], [5, 17]];

/** Every tracked hand (pointing ones too) as thick capsules, in crop px. */
export function rasterHands(hands: { lm: V2[] }[], FW: number, FH: number, x0: number, y0: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (const hd of hands) {
    if (hd.lm.length < 21) continue;
    const P = hd.lm.map((p) => ({ x: p.x * FW - x0, y: p.y * FH - y0 }));
    const span = Math.hypot(P[9].x - P[0].x, P[9].y - P[0].y);
    const r = span * 0.2 + 3;
    for (const [a, b] of BONES) {
      const A = P[a], B = P[b];
      const bx0 = Math.max(0, Math.floor(Math.min(A.x, B.x) - r)), bx1 = Math.min(w - 1, Math.ceil(Math.max(A.x, B.x) + r));
      const by0 = Math.max(0, Math.floor(Math.min(A.y, B.y) - r)), by1 = Math.min(h - 1, Math.ceil(Math.max(A.y, B.y) + r));
      const dx = B.x - A.x, dy = B.y - A.y, L = dx * dx + dy * dy || 1;
      for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
        const t = Math.max(0, Math.min(1, ((x - A.x) * dx + (y - A.y) * dy) / L));
        if (Math.hypot(x - A.x - t * dx, y - A.y - t * dy) <= r) out[y * w + x] = 1;
      }
    }
  }
  return out;
}

/**
 * Pull–push inpainting: untrusted texels get a smooth blend of the trusted surface around them
 * (multi-scale, so large gaps like a finger fill as cleanly as thin rim bands).
 */
export function pullPushFill(data: Uint8ClampedArray, w: number, h: number, trusted: Uint8Array) {
  type Lv = { w: number; h: number; c: Float32Array; a: Float32Array };
  const L0: Lv = { w, h, c: new Float32Array(w * h * 3), a: new Float32Array(w * h) };
  for (let i = 0; i < w * h; i++) if (trusted[i]) { L0.a[i] = 1; L0.c[i * 3] = data[i * 4]; L0.c[i * 3 + 1] = data[i * 4 + 1]; L0.c[i * 3 + 2] = data[i * 4 + 2]; }
  const levels: Lv[] = [L0];
  while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
    const p = levels[levels.length - 1];
    const nw = Math.max(1, Math.ceil(p.w / 2)), nh = Math.max(1, Math.ceil(p.h / 2));
    const q: Lv = { w: nw, h: nh, c: new Float32Array(nw * nh * 3), a: new Float32Array(nw * nh) };
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const i = y * p.w + x, j = (y >> 1) * nw + (x >> 1), a = p.a[i];
      if (!a) continue;
      q.a[j] += a; q.c[j * 3] += p.c[i * 3] * a; q.c[j * 3 + 1] += p.c[i * 3 + 1] * a; q.c[j * 3 + 2] += p.c[i * 3 + 2] * a;
    }
    for (let j = 0; j < nw * nh; j++) if (q.a[j] > 0) { const k = 1 / q.a[j]; q.c[j * 3] *= k; q.c[j * 3 + 1] *= k; q.c[j * 3 + 2] *= k; q.a[j] = Math.min(1, q.a[j]); }
    levels.push(q);
  }
  for (let li = levels.length - 2; li >= 0; li--) {
    const p = levels[li], q = levels[li + 1];
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const i = y * p.w + x, a = p.a[i];
      if (a >= 1) continue;
      // bilinear sample of the coarser level
      const fx = Math.max(0, Math.min(q.w - 1, (x + 0.5) / 2 - 0.5)), fy = Math.max(0, Math.min(q.h - 1, (y + 0.5) / 2 - 0.5));
      const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
      const ix1 = Math.min(q.w - 1, ix + 1), iy1 = Math.min(q.h - 1, iy + 1);
      for (let c = 0; c < 3; c++) {
        const v = (q.c[(iy * q.w + ix) * 3 + c] * (1 - tx) + q.c[(iy * q.w + ix1) * 3 + c] * tx) * (1 - ty)
          + (q.c[(iy1 * q.w + ix) * 3 + c] * (1 - tx) + q.c[(iy1 * q.w + ix1) * 3 + c] * tx) * ty;
        p.c[i * 3 + c] = p.c[i * 3 + c] * a + v * (1 - a);
      }
      p.a[i] = 1;
    }
  }
  for (let i = 0; i < w * h; i++) if (!trusted[i]) { data[i * 4] = L0.c[i * 3]; data[i * 4 + 1] = L0.c[i * 3 + 1]; data[i * 4 + 2] = L0.c[i * 3 + 2]; }
}

/**
 * Edge-preserving smoothing (a small bilateral filter): webcam noise and compression blocks are
 * blown up when a small object becomes a big creature; printed details and edges stay.
 */
export function smoothSurface(data: Uint8ClampedArray, w: number, h: number) {
  const src = data.slice();
  const R = w * h > 160000 ? 2 : 1;
  const sc = 2 * 16 * 16;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const r0 = src[i], g0 = src[i + 1], b0 = src[i + 2];
    let r = 0, g = 0, b = 0, ws = 0;
    for (let dy = -R; dy <= R; dy++) {
      const yy = y + dy; if (yy < 0 || yy >= h) continue;
      for (let dx = -R; dx <= R; dx++) {
        const xx = x + dx; if (xx < 0 || xx >= w) continue;
        const j = (yy * w + xx) * 4;
        const dr = src[j] - r0, dg = src[j + 1] - g0, db = src[j + 2] - b0;
        const wgt = Math.exp(-(dr * dr + dg * dg + db * db) / sc - (dx * dx + dy * dy) / (2 * R * R));
        r += src[j] * wgt; g += src[j + 1] * wgt; b += src[j + 2] * wgt; ws += wgt;
      }
    }
    data[i] = r / ws; data[i + 1] = g / ws; data[i + 2] = b / ws;
  }
}

/**
 * Object cutout → creature data. Runs inside the vision worker (no DOM, no three.js), so the
 * main thread never stalls while an object is being turned into a creature.
 */
export interface Mask { w: number; h: number; data: Float32Array }
export interface RGBA { w: number; h: number; data: Uint8ClampedArray }
/** raw frame px → world (z = 0 plane): world = a * raw + b (the camera looks straight ahead) */
export interface RawToWorld { ax: number; bx: number; ay: number; by: number }

export interface BuildRequest {
  conf: Mask;
  frame: RGBA;
  /** Point the user picked, raw-normalised. */
  seed: V2;
  /** Hands in raw-normalised coords; a pointing hand is never treated as holding the object. */
  hands: { lm: V2[]; pointing: boolean }[];
  map: RawToWorld;
  /** Resolution of the live-inpainting hole map relative to the frame. */
  holeScale: number;
  /** Optional relief (0..1, near = 1) sampled in raw-normalised coords. */
  relief?: (nx: number, ny: number) => number;
  /** On-device classifier: top guesses for the cut-out object (RGBA, alpha = object). */
  classify?: (img: RGBA) => Promise<{ name: string; score: number }[]>;
}

export interface HoleMap {
  x0: number; y0: number; w: number; h: number; data: Uint8Array;
  /**
   * What the real object looked like (16×16 RGB over its bbox, raw px). The app keeps checking the
   * live video against it: once the real object is moved away, the footprint is dropped at once.
   */
  ref?: { x0: number; y0: number; w: number; h: number; rgb: Uint8Array };
}
export type BuildPayload =
  | { ok: false; reason: 'too-small' | 'too-big' | 'nothing' }
  | {
    ok: true;
    contour: V2[]; holes: V2[][]; at: V2; growTo: number;
    tex: { x0: number; y0: number; w: number; h: number; data: Uint8ClampedArray };
    thumb: { w: number; h: number; data: Uint8ClampedArray };
    color: [number, number, number];
    held: boolean;
    label?: string;
    shape?: string;
    /** Texture diagnostics: share of the surface from trusted pixels, hand pixels removed, rim band. */
    quality?: { trusted: number; handPx: number; band: number; guesses?: string[] };
    floorY?: number;
    hole?: HoleMap;
    body: BodyData;
  };

const MIN_SIZE = 0.9, MAX_SIZE = 3.0;

function pointInPoly(p: V2, poly: V2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function hull(pts: V2[]): V2[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: V2, a: V2, b: V2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo: V2[] = [], up: V2[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  up.pop(); lo.pop();
  return lo.concat(up);
}

/** Grow the object's own colours outward so texture filtering at the rim never picks up background. */
export function bleedColours(data: Uint8ClampedArray, w: number, h: number, inside: Uint8Array, iterations: number) {
  let cur = inside.slice();
  for (let it = 0; it < iterations; it++) {
    const next = cur.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (cur[i]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (!cur[j]) continue;
        r += data[j * 4]; g += data[j * 4 + 1]; b += data[j * 4 + 2]; n++;
      }
      if (n) { data[i * 4] = r / n; data[i * 4 + 1] = g / n; data[i * 4 + 2] = b / n; next[i] = 1; }
    }
    cur = next;
  }
  for (let i = 0; i < w * h; i++) data[i * 4 + 3] = 255;
}

/**
 * Live-inpainting hole map: for every texel of the object's footprint, the distance (in texels,
 * ≤ 255) to the nearest non-hole texel to the left, right, above and below. The compositor
 * mirrors the *live* video across those edges each frame, so the spot stays consistent with
 * the current lighting and anything moving past it — no frozen ghost of the old frame.
 */
export function holeDistances(hole: BinMask): Uint8Array {
  const { w, h, data } = hole;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (!data[y * w + x]) { x++; continue; }
      const a = x;
      while (x < w && data[y * w + x]) x++;
      const b = x - 1;
      for (let i = a; i <= b; i++) { const k = (y * w + i) * 4; out[k] = Math.min(255, i - a + 1); out[k + 1] = Math.min(255, b - i + 1); }
    }
  }
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (!data[y * w + x]) { y++; continue; }
      const a = y;
      while (y < h && data[y * w + x]) y++;
      const b = y - 1;
      for (let i = a; i <= b; i++) { const k = (i * w + x) * 4; out[k + 2] = Math.min(255, i - a + 1); out[k + 3] = Math.min(255, b - i + 1); }
    }
  }
  return out;
}

const NOT_OBJECTS = /^(hand|person|table)$/;

export async function buildFromCut(req: BuildRequest): Promise<BuildPayload> {
  const { conf, frame, map } = req;
  const FW = frame.w, FH = frame.h;
  const m = threshold(conf.data, conf.w, conf.h, 0.5);
  const seedPx = { x: req.seed.x * conf.w, y: req.seed.y * conf.h };

  // A hand counts as holding the object only if several of its landmarks lie on the object.
  // Only such a hand is cut out of the mask; a pointing hand merely hovers.
  let held = false;
  for (const hd of req.hands) {
    if (hd.pointing) continue;
    let onObject = 0;
    for (const p of hd.lm) {
      const x = Math.round(p.x * conf.w), y = Math.round(p.y * conf.h);
      let hit = false;
      for (let dy = -4; dy <= 4 && !hit; dy += 4) for (let dx = -4; dx <= 4 && !hit; dx += 4) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < conf.w && yy < conf.h && m.data[yy * conf.w + xx]) hit = true;
      }
      if (hit) onObject++;
    }
    if (onObject < 3) continue;
    held = true;
    const hh = hull(hd.lm);
    const c = hh.reduce((acc, p) => ({ x: acc.x + p.x / hh.length, y: acc.y + p.y / hh.length }), { x: 0, y: 0 });
    const big = hh.map((p) => ({ x: (c.x + (p.x - c.x) * 1.2) * conf.w, y: (c.y + (p.y - c.y) * 1.2) * conf.h }));
    if (pointInPoly(seedPx, big)) continue;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of big) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
    for (let y = Math.max(0, Math.floor(minY)); y < Math.min(conf.h, Math.ceil(maxY)); y++)
      for (let x = Math.max(0, Math.floor(minX)); x < Math.min(conf.w, Math.ceil(maxX)); x++)
        if (pointInPoly({ x, y }, big)) m.data[y * conf.w + x] = 0;
  }

  // A finger pointing at (or touching) the object is often segmented as part of it — it would
  // become a strange tail. Cut every hand out of the mask, then close only the notches it left
  // *inside* the object (a closing bridges gaps the object surrounds; a finger sticking out
  // stays removed).
  {
    const hm = rasterHands(req.hands, conf.w, conf.h, 0, 0, conf.w, conf.h);
    let overlap = 0;
    for (let i = 0; i < hm.length; i++) if (hm[i] && m.data[i]) overlap++;
    if (overlap > 0) {
      let r = 0;
      for (const hd of req.hands) if (hd.lm.length >= 21) r = Math.max(r, Math.hypot((hd.lm[9].x - hd.lm[0].x) * conf.w, (hd.lm[9].y - hd.lm[0].y) * conf.h) * 0.2 + 3);
      const cut: BinMask = { w: conf.w, h: conf.h, data: m.data.map((v, i) => (v && !hm[i] ? 1 : 0)) };
      const rc = Math.max(2, Math.round(r * 1.3));
      const closed = erode(dilate(cut, rc), rc);
      for (let i = 0; i < hm.length; i++) m.data[i] = cut.data[i] || (hm[i] && closed.data[i]) ? 1 : 0;
    }
  }

  let small = downscale(m, 480);
  const f = conf.w / small.w;
  {
    // the frame at the small mask's resolution, for colour-based hole recovery (mug handles…)
    const rgba = new Uint8ClampedArray(small.w * small.h * 4);
    for (let y = 0; y < small.h; y++) for (let x = 0; x < small.w; x++) {
      const sx = Math.min(FW - 1, Math.floor(((x + 0.5) * f * FW) / conf.w)), sy = Math.min(FH - 1, Math.floor(((y + 0.5) * f * FH) / conf.h));
      const s = (sy * FW + sx) * 4, d = (y * small.w + x) * 4;
      rgba[d] = frame.data[s]; rgba[d + 1] = frame.data[s + 1]; rgba[d + 2] = frame.data[s + 2]; rgba[d + 3] = 255;
    }
    small = carveHoles(keepComponent(small, { x: seedPx.x / f, y: seedPx.y / f }), rgba);
  }
  const shape = maskToShape(erode(small, 1), { x: seedPx.x / f, y: seedPx.y / f }, 150);
  const outline = shape.outer;
  if (outline.length < 10) return { ok: false, reason: 'nothing' };
  const frac = Math.abs(polygonArea(outline)) / (small.w * small.h);
  if (frac < 0.0015) return { ok: false, reason: 'too-small' };
  if (frac > 0.62) return { ok: false, reason: 'too-big' };

  // outline in raw frame px
  const toRaw = (p: V2) => ({ x: (p.x * f * FW) / conf.w, y: (p.y * f * FH) / conf.h });
  const rawPts = outline.map(toRaw);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of rawPts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const pad = 4;
  x0 = Math.max(0, Math.floor(x0 - pad)); y0 = Math.max(0, Math.floor(y0 - pad));
  x1 = Math.min(FW, Math.ceil(x1 + pad)); y1 = Math.min(FH, Math.ceil(y1 + pad));
  const cw = Math.max(2, x1 - x0), ch = Math.max(2, y1 - y0);

  // texture: the object's real pixels — only the ones we can trust. Edge pixels mix in the
  // background (they'd be stretched over the body's sides as streaks), a finger pointing at the
  // object is not part of it, and stray blobs of the cutout are not the object. Everything
  // untrusted is filled smoothly from the trusted surface, then sensor noise is smoothed out.
  const holesRaw = shape.holes.map((l) => l.map(toRaw));
  const geo = rasterLoops([rawPts, ...holesRaw], x0, y0, cw, ch);
  const handMask = rasterHands(req.hands, FW, FH, x0, y0, cw, ch);
  let trusted: BinMask = { w: cw, h: ch, data: new Uint8Array(cw * ch) };
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const i = y * cw + x;
    const mx = Math.min(conf.w - 1, Math.floor(((x0 + x) / FW) * conf.w));
    const my = Math.min(conf.h - 1, Math.floor(((y0 + y) / FH) * conf.h));
    trusted.data[i] = geo[i] && conf.data[my * conf.w + mx] > 0.6 ? 1 : 0;
  }
  const band = Math.max(2, Math.round(Math.min(cw, ch) / 60));
  trusted = erode(trusted, band);
  for (let i = 0; i < cw * ch; i++) if (handMask[i]) trusted.data[i] = 0;
  const tex = new Uint8ClampedArray(cw * ch * 4);
  const thumb = new Uint8ClampedArray(cw * ch * 4);
  let cr = 0, cg = 0, cb = 0, cn = 0;
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const s = ((y0 + y) * FW + (x0 + x)) * 4, d = (y * cw + x) * 4, i = y * cw + x;
    tex[d] = frame.data[s]; tex[d + 1] = frame.data[s + 1]; tex[d + 2] = frame.data[s + 2]; tex[d + 3] = 255;
    if (trusted.data[i] && (x + y) % 3 === 0) { cr += frame.data[s]; cg += frame.data[s + 1]; cb += frame.data[s + 2]; cn++; }
  }
  const trustedN = trusted.data.reduce((a, b) => a + b, 0);
  if (trustedN > 50) pullPushFill(tex, cw, ch, trusted.data);
  else bleedColours(tex, cw, ch, geo, 12);
  smoothSurface(tex, cw, ch);
  for (let i = 0; i < cw * ch; i++) {
    thumb[i * 4] = tex[i * 4]; thumb[i * 4 + 1] = tex[i * 4 + 1]; thumb[i * 4 + 2] = tex[i * 4 + 2];
    thumb[i * 4 + 3] = geo[i] ? 255 : 0;
  }
  const quality = { trusted: trustedN / Math.max(1, geo.reduce((a, b) => a + b, 0)), handPx: handMask.reduce((a, b) => a + (b ? 1 : 0), 0), band };

  // what is it? (shapes the body: a mug is a cylinder, a phone a slab…) — the classifier sees the
  // cut-out alone and the object in its surroundings; the best guess of either wins
  let label: string | undefined;
  let guesses: string[] = [];
  if (req.classify) {
    const side = Math.min(FW, FH, Math.round(Math.max(cw, ch) * 1.5));
    const sx0 = Math.max(0, Math.min(FW - side, Math.round(x0 + cw / 2 - side / 2)));
    const sy0 = Math.max(0, Math.min(FH - side, Math.round(y0 + ch / 2 - side / 2)));
    const ctx = new Uint8ClampedArray(side * side * 4);
    for (let y = 0; y < side; y++) ctx.set(frame.data.subarray(((sy0 + y) * FW + sx0) * 4, ((sy0 + y) * FW + sx0 + side) * 4), y * side * 4);
    // the cut-out decides; the surroundings only back up a guess (neighbouring objects would
    // otherwise win: a watch next to a plant)
    const cut = await req.classify({ w: cw, h: ch, data: thumb });
    const around = await req.classify({ w: side, h: side, data: ctx });
    const ctxOf = new Map(around.map((c) => [c.name, c.score]));
    const cands = cut.map((c) => ({ name: c.name, score: c.score * 0.65 + (ctxOf.get(c.name) ?? 0) * 0.35 }))
      .filter((c) => !NOT_OBJECTS.test(c.name)).sort((a, b) => b.score - a.score);
    guesses = [...cands.slice(0, 3).map((c) => `${c.name} ${c.score.toFixed(2)}`), `ctx: ${around[0]?.name}`];
    // a confident guess wins; a weak one only if the outline agrees with it
    const geo0 = outlineShape(rawPts, holesRaw);
    const known = cands.filter((c) => identityOf(c.name).kind !== 'generic');
    label = known.find((c) => c.score >= 0.25)?.name ?? geo0.hint
      ?? known.find((c) => c.score >= 0.15 && identityOf(c.name).shape === geo0.shape)?.name
      ?? (cands[0] && cands[0].score >= 0.3 ? cands[0].name : undefined);
  }
  let ident = identityOf(label);
  if (ident.kind === 'generic') ident = { ...ident, shape: outlineShape(rawPts, holesRaw).shape };
  // a phone or a book has straight edges: a ragged cut-out of a clear rectangle becomes one
  if (ident.shape === 'slab' && holesRaw.length === 0) {
    const r = fitRect(rawPts);
    if (r) { for (let i = 0; i < rawPts.length; i++) rawPts[i] = r[i]; }
  }

  // outline → world, centred; size reached by growing during inflation
  const toWorld = (p: V2) => ({ x: map.ax * p.x + map.bx, y: map.ay * p.y + map.by });
  const world = rawPts.map(toWorld);
  let wx0 = Infinity, wx1 = -Infinity, wy0 = Infinity, wy1 = -Infinity;
  for (const p of world) { wx0 = Math.min(wx0, p.x); wx1 = Math.max(wx1, p.x); wy0 = Math.min(wy0, p.y); wy1 = Math.max(wy1, p.y); }
  const size = Math.max(wx1 - wx0, wy1 - wy0);
  const growTo = size > MAX_SIZE ? MAX_SIZE / size : size < MIN_SIZE ? MIN_SIZE / size : 1;
  const cx = (wx0 + wx1) / 2, cy = (wy0 + wy1) / 2;
  const contour = world.map((p) => ({ x: p.x - cx, y: p.y - cy }));
  const holes = shape.holes.map((loop) => loop.map((p) => { const w = toWorld(toRaw(p)); return { x: w.x - cx, y: w.y - cy }; }));
  const worldToRaw = (lx: number, ly: number) => ({ x: (lx + cx - map.bx) / map.ax, y: (ly + cy - map.by) / map.ay });
  const uvOf = (lx: number, ly: number): [number, number] => {
    const r = worldToRaw(lx, ly);
    return [(r.x - x0) / cw, 1 - (r.y - y0) / ch];
  };
  const relief = req.relief ? (lx: number, ly: number) => { const r = worldToRaw(lx, ly); return req.relief!(r.x / FW, r.y / FH); } : undefined;
  const body = buildBody(contour, uvOf, { holes, relief, shape: ident.shape });

  const payload: BuildPayload = {
    ok: true, contour, holes, at: { x: cx, y: cy }, growTo,
    tex: { x0, y0, w: cw, h: ch, data: tex }, thumb: { w: cw, h: ch, data: thumb },
    color: cn ? [cr / cn / 255, cg / cn / 255, cb / cn / 255] : [1, 0.7, 0.5],
    held, body, label, shape: ident.shape, quality: { ...quality, guesses },
  };

  if (!held) {
    // resting on a surface: the floor goes where it stood, and its spot is inpainted live
    payload.floorY = cy + Math.min(...contour.map((p) => p.y));
    const s = req.holeScale;
    const HW = Math.round(FW * s), HH = Math.round(FH * s);
    const marg = Math.round(Math.max(cw, ch) * 0.15 * s) + 6;
    const hx0 = Math.max(0, Math.floor(x0 * s) - marg), hy0 = Math.max(0, Math.floor(y0 * s) - marg);
    const hx1 = Math.min(HW, Math.ceil(x1 * s) + marg), hy1 = Math.min(HH, Math.ceil(y1 * s) + marg);
    const hw = hx1 - hx0, hh = hy1 - hy0;
    let hm: BinMask = { w: hw, h: hh, data: new Uint8Array(hw * hh) };
    for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) {
      const mx = Math.min(conf.w - 1, Math.floor((((hx0 + x + 0.5) / s) / FW) * conf.w));
      const my = Math.min(conf.h - 1, Math.floor((((hy0 + y + 0.5) / s) / FH) * conf.h));
      if (conf.data[my * conf.w + mx] > 0.15) hm.data[y * hw + x] = 1;
    }
    hm = dilate(fillHoles(hm), Math.max(2, Math.round((Math.max(cw, ch) * s) / 26)));
    const rgb = new Uint8Array(16 * 16 * 3);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const sx = Math.min(FW - 1, Math.floor(x0 + ((x + 0.5) / 16) * cw)), sy = Math.min(FH - 1, Math.floor(y0 + ((y + 0.5) / 16) * ch));
      const s = (sy * FW + sx) * 4, d = (y * 16 + x) * 3;
      rgb[d] = frame.data[s]; rgb[d + 1] = frame.data[s + 1]; rgb[d + 2] = frame.data[s + 2];
    }
    payload.hole = { x0: hx0, y0: hy0, w: hw, h: hh, data: holeDistances(hm), ref: { x0, y0, w: cw, h: ch, rgb } };
  }
  return payload;
}
