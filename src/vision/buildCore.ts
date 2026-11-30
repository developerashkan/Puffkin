import type { V2 } from '../util/math';
import { buildBody, type BodyData } from '../creature/body';
import { carveHoles, dilate, downscale, erode, fillHoles, keepComponent, maskToShape, polygonArea, threshold, type BinMask } from '../creature/contour';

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

export function buildFromCut(req: BuildRequest): BuildPayload {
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

  // texture: the object's real pixels, colours bled outward past the rim
  const tex = new Uint8ClampedArray(cw * ch * 4);
  const inside = new Uint8Array(cw * ch);
  let cr = 0, cg = 0, cb = 0, cn = 0;
  const thumb = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const s = ((y0 + y) * FW + (x0 + x)) * 4, d = (y * cw + x) * 4;
    tex[d] = thumb[d] = frame.data[s]; tex[d + 1] = thumb[d + 1] = frame.data[s + 1]; tex[d + 2] = thumb[d + 2] = frame.data[s + 2];
    const mx = Math.min(conf.w - 1, Math.floor(((x0 + x) / FW) * conf.w));
    const my = Math.min(conf.h - 1, Math.floor(((y0 + y) / FH) * conf.h));
    const isIn = conf.data[my * conf.w + mx] > 0.7;
    inside[y * cw + x] = isIn ? 1 : 0;
    thumb[d + 3] = isIn ? 255 : 0;
    if (isIn && (x + y) % 3 === 0) { cr += frame.data[s]; cg += frame.data[s + 1]; cb += frame.data[s + 2]; cn++; }
  }
  bleedColours(tex, cw, ch, inside, 10);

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
  const body = buildBody(contour, uvOf, { holes, relief });

  const payload: BuildPayload = {
    ok: true, contour, holes, at: { x: cx, y: cy }, growTo,
    tex: { x0, y0, w: cw, h: ch, data: tex }, thumb: { w: cw, h: ch, data: thumb },
    color: cn ? [cr / cn / 255, cg / cn / 255, cb / cn / 255] : [1, 0.7, 0.5],
    held, body,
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
