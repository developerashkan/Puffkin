import type { V2 } from '../util/math';

/** Binary mask, row-major, 1 = foreground. */
export interface BinMask { w: number; h: number; data: Uint8Array }

export function threshold(src: ArrayLike<number>, w: number, h: number, t = 0.5): BinMask {
  const data = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) data[i] = src[i] > t ? 1 : 0;
  return { w, h, data };
}

/** Nearest-neighbour downscale so contour work stays cheap regardless of camera resolution. */
export function downscale(m: BinMask, maxW: number): BinMask {
  if (m.w <= maxW) return m;
  const f = m.w / maxW;
  const w = maxW, h = Math.max(1, Math.round(m.h / f));
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(m.h - 1, Math.floor(y * f));
    for (let x = 0; x < w; x++) data[y * w + x] = m.data[sy * m.w + Math.min(m.w - 1, Math.floor(x * f))];
  }
  return { w, h, data };
}

export function countOn(m: BinMask): number {
  let n = 0;
  for (let i = 0; i < m.data.length; i++) n += m.data[i];
  return n;
}

/** Box erode / dilate with a square of radius r (separable). */
function morph(m: BinMask, r: number, dilate: boolean): BinMask {
  const { w, h } = m;
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        const s = xx < 0 || xx >= w ? 0 : m.data[y * w + xx];
        if (dilate ? s : !s) { v = dilate ? 1 : 0; break; }
      }
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        const s = yy < 0 || yy >= h ? 0 : tmp[yy * w + x];
        if (dilate ? s : !s) { v = dilate ? 1 : 0; break; }
      }
      out[y * w + x] = v;
    }
  }
  return { w, h, data: out };
}
export const dilate = (m: BinMask, r: number) => (r > 0 ? morph(m, r, true) : m);
export const erode = (m: BinMask, r: number) => (r > 0 ? morph(m, r, false) : m);
/** Close then open: fills pin-holes and removes specks, rounding the silhouette. */
export const smoothMask = (m: BinMask, r: number) => erode(dilate(erode(dilate(m, r), r), r), r);

/** Keep one 4-connected component: the one containing `seed`, else the one nearest to it, else the largest. */
export function keepComponent(m: BinMask, seed?: V2): BinMask {
  const { w, h, data } = m;
  const label = new Int32Array(w * h).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  let best = -1, bestScore = Infinity;
  for (let i = 0; i < w * h; i++) {
    if (!data[i] || label[i] >= 0) continue;
    const id = sizes.length;
    let n = 0, minD = Infinity, contains = false;
    stack.push(i); label[i] = id;
    while (stack.length) {
      const j = stack.pop()!;
      n++;
      const x = j % w, y = (j / w) | 0;
      if (seed) {
        const dd = (x - seed.x) ** 2 + (y - seed.y) ** 2;
        if (dd < minD) minD = dd;
        if (Math.abs(x - seed.x) < 1 && Math.abs(y - seed.y) < 1) contains = true;
      }
      if (x > 0 && data[j - 1] && label[j - 1] < 0) { label[j - 1] = id; stack.push(j - 1); }
      if (x < w - 1 && data[j + 1] && label[j + 1] < 0) { label[j + 1] = id; stack.push(j + 1); }
      if (y > 0 && data[j - w] && label[j - w] < 0) { label[j - w] = id; stack.push(j - w); }
      if (y < h - 1 && data[j + w] && label[j + w] < 0) { label[j + w] = id; stack.push(j + w); }
    }
    sizes.push(n);
    // contains seed wins; otherwise nearest (with a size bonus so specks lose)
    const score = seed ? (contains ? -1e12 : minD / Math.sqrt(n)) : -n;
    if (score < bestScore) { bestScore = score; best = id; }
  }
  const out = new Uint8Array(w * h);
  if (best >= 0) for (let i = 0; i < w * h; i++) out[i] = label[i] === best ? 1 : 0;
  return { w, h, data: out };
}

/** Fill enclosed background holes (background not connected to the border). */
export function fillHoles(m: BinMask): BinMask {
  const { w, h, data } = m;
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (i: number) => { if (!data[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const j = stack.pop()!;
    const x = j % w, y = (j / w) | 0;
    if (x > 0) push(j - 1);
    if (x < w - 1) push(j + 1);
    if (y > 0) push(j - w);
    if (y < h - 1) push(j + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = outside[i] ? 0 : 1;
  return { w, h, data: out };
}

export function bbox(m: BinMask) {
  let minX = m.w, minY = m.h, maxX = -1, maxY = -1;
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (m.data[y * m.w + x]) {
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, empty: maxX < 0 };
}

// Clockwise in a y-down image: W, NW, N, NE, E, SE, S, SW
const DX = [-1, -1, 0, 1, 1, 1, 0, -1];
const DY = [0, -1, -1, -1, 0, 1, 1, 1];

/** Moore-neighbour boundary trace of the (single) foreground component, with Jacob's stopping criterion. */
export function traceContour(m: BinMask): V2[] {
  const { w, h, data } = m;
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] === 1;
  let sx = -1, sy = -1;
  outer: for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[y * w + x]) { sx = x; sy = y; break outer; }
  if (sx < 0) return [];
  const pts: V2[] = [{ x: sx, y: sy }];
  let cx = sx, cy = sy;
  let bDir = 0; // backtrack is West of the start (guaranteed background by scan order)
  const startB = bDir;
  const maxIter = w * h * 4;
  for (let it = 0; it < maxIter; it++) {
    let found = -1;
    for (let k = 1; k <= 8; k++) {
      const dIdx = (bDir + k) % 8;
      if (on(cx + DX[dIdx], cy + DY[dIdx])) { found = dIdx; break; }
    }
    if (found < 0) break; // isolated pixel
    const prevDir = (found + 7) % 8; // last background neighbour checked (relative to current)
    const bx = cx + DX[prevDir], by = cy + DY[prevDir];
    cx += DX[found]; cy += DY[found];
    // direction from new current to backtrack pixel
    let nb = 0;
    for (let k = 0; k < 8; k++) if (cx + DX[k] === bx && cy + DY[k] === by) { nb = k; break; }
    bDir = nb;
    if (cx === sx && cy === sy && bDir === startB) break;
    pts.push({ x: cx, y: cy });
  }
  return pts;
}

export function polygonArea(p: readonly V2[]): number {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j].x * p[i].y - p[i].x * p[j].y);
  return a / 2;
}

export function perimeter(p: readonly V2[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += Math.hypot(b.x - a.x, b.y - a.y); }
  return s;
}

/** Circular moving-average smoothing. */
export function smoothPolyline(p: readonly V2[], radius: number, iterations = 1): V2[] {
  let cur = p.slice();
  const n = cur.length;
  if (n < 3 || radius < 1) return cur;
  for (let it = 0; it < iterations; it++) {
    const nxt: V2[] = new Array(n);
    for (let i = 0; i < n; i++) {
      let x = 0, y = 0;
      for (let k = -radius; k <= radius; k++) { const q = cur[(i + k + n) % n]; x += q.x; y += q.y; }
      nxt[i] = { x: x / (2 * radius + 1), y: y / (2 * radius + 1) };
    }
    cur = nxt;
  }
  return cur;
}

/** Resample a closed polygon to n points evenly spaced by arc length. */
export function resample(p: readonly V2[], n: number): V2[] {
  const L = perimeter(p);
  if (p.length < 2 || L === 0) return p.slice();
  const step = L / n;
  const out: V2[] = [];
  let i = 0, acc = 0;
  let a = p[0], b = p[1 % p.length];
  let seg = Math.hypot(b.x - a.x, b.y - a.y);
  for (let k = 0; k < n; k++) {
    const target = k * step;
    while (acc + seg < target && i < p.length * 2) {
      acc += seg; i++;
      a = p[i % p.length]; b = p[(i + 1) % p.length];
      seg = Math.hypot(b.x - a.x, b.y - a.y);
    }
    const t = seg > 0 ? (target - acc) / seg : 0;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

export function pointInPolygon(pt: V2, poly: readonly V2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function distToPolygon(pt: V2, poly: readonly V2[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    const vx = b.x - a.x, vy = b.y - a.y;
    const l2 = vx * vx + vy * vy;
    let t = l2 > 0 ? ((pt.x - a.x) * vx + (pt.y - a.y) * vy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = a.x + vx * t - pt.x, dy = a.y + vy * t - pt.y;
    const dd = dx * dx + dy * dy;
    if (dd < best) best = dd;
  }
  return Math.sqrt(best);
}

/** Background regions enclosed by the object (not connected to the border), each as its own mask. */
export function enclosedHoles(m: BinMask, minArea: number): BinMask[] {
  const { w, h, data } = m;
  const label = new Int32Array(w * h).fill(-1);
  const stack: number[] = [];
  const out: BinMask[] = [];
  let id = 0;
  for (let i = 0; i < w * h; i++) {
    if (data[i] || label[i] >= 0) continue;
    const members: number[] = [];
    let touchesBorder = false;
    stack.push(i); label[i] = id;
    while (stack.length) {
      const j = stack.pop()!;
      members.push(j);
      const x = j % w, y = (j / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesBorder = true;
      const nb = [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, y > 0 ? j - w : -1, y < h - 1 ? j + w : -1];
      for (const k of nb) if (k >= 0 && !data[k] && label[k] < 0) { label[k] = id; stack.push(k); }
    }
    id++;
    if (!touchesBorder && members.length >= minArea) {
      const d = new Uint8Array(w * h);
      for (const j of members) d[j] = 1;
      out.push({ w, h, data: d });
    }
  }
  return out;
}

/**
 * Segmentation models tend to fill openings (a mug handle, the gap under an arm). Recover them by
 * colour: pixels inside the mask that look like the background just outside it (and not like the
 * object's own colours), forming an enclosed region of reasonable size, are carved out as holes.
 * `rgba` is the image at the mask's resolution.
 */
export function carveHoles(m: BinMask, rgba: ArrayLike<number>, minFrac = 0.01): BinMask {
  const { w, h, data } = m;
  const ring = dilate(m, 3), core = erode(m, 4);
  const bg: number[][] = [], obj: number[][] = [];
  const col = (i: number) => [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]];
  for (let i = 0; i < w * h; i++) {
    if (ring.data[i] && !data[i] && (i % 3 === 0)) bg.push(col(i));
    if (core.data[i] && i % 5 === 0) obj.push(col(i));
  }
  if (bg.length < 10 || obj.length < 10) return m;
  // small palettes (every k-th sample) keep this fast
  const thin = (arr: number[][], max: number) => arr.filter((_, i) => i % Math.max(1, Math.floor(arr.length / max)) === 0);
  const near = (c: number[], pal: number[][]) => {
    let best = Infinity;
    for (const p of pal) { const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2; if (d < best) best = d; }
    return Math.sqrt(best);
  };
  const B = thin(bg, 160);
  // the object's palette must not contain background colours (the filled-in hole itself is inside the mask)
  const O = thin(obj, 400).filter((c) => near(c, B) > 28).slice(0, 160);
  if (O.length < 5) return m; // object and background look alike: don't guess
  const cand = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!data[i]) continue;
    const c = col(i);
    const db = near(c, B), dobj = near(c, O);
    if (db < 28 && db < dobj * 0.55) cand[i] = 1;
  }
  // keep candidate blobs that are fully surrounded by object pixels and big enough
  const area = countOn(m);
  const seen = new Uint8Array(w * h);
  const out = new Uint8Array(data);
  const stack: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (!cand[i] || seen[i]) continue;
    const members: number[] = [];
    let open = false;
    stack.push(i); seen[i] = 1;
    while (stack.length) {
      const j = stack.pop()!;
      members.push(j);
      const x = j % w, y = (j / w) | 0;
      for (const k of [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, y > 0 ? j - w : -1, y < h - 1 ? j + w : -1]) {
        if (k < 0) { open = true; continue; }
        if (!data[k]) open = true; // touches the outside → just edge noise
        else if (cand[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    if (open || members.length < area * minFrac || members.length > area * 0.3) continue;
    // A real opening shows something *different* from the object around it (the table through a
    // mug handle). Shading on the object itself (the dark side of an apple, a reflection) has the
    // same hue as its surroundings: never carve that — it leaves broken holes in the creature.
    const blob = new Uint8Array(w * h);
    for (const j of members) blob[j] = 1;
    const around = dilate({ w, h, data: blob }, 3);
    let br = 0, bgc = 0, bb = 0, rr = 0, rg = 0, rb = 0, rn = 0;
    for (const j of members) { br += rgba[j * 4]; bgc += rgba[j * 4 + 1]; bb += rgba[j * 4 + 2]; }
    for (let j = 0; j < w * h; j++) if (around.data[j] && !blob[j] && data[j]) { rr += rgba[j * 4]; rg += rgba[j * 4 + 1]; rb += rgba[j * 4 + 2]; rn++; }
    if (!rn) continue;
    const n = members.length;
    const chroma = (r: number, g: number, b: number) => { const s = r + g + b + 1; return [r / s, g / s]; };
    const [c1, c2] = [chroma(br / n, bgc / n, bb / n), chroma(rr / rn, rg / rn, rb / rn)];
    const dChroma = Math.hypot(c1[0] - c2[0], c1[1] - c2[1]) * 100;
    const dLuma = Math.abs((br + bgc + bb) / n - (rr + rg + rb) / rn) / 3;
    if (dChroma > 12 || (dChroma > 6 && dLuma > 60)) for (const j of members) out[j] = 0;
  }
  return { w, h, data: out };
}

export interface Shape2D { outer: V2[]; holes: V2[][] }

/**
 * Raw confidence mask → outline plus real holes (a mug handle, a ring, a donut).
 * Tiny holes (segmentation noise) are filled; big enclosed ones are kept as holes.
 */
export function maskToShape(m: BinMask, seed?: V2, points = 110): Shape2D {
  let b = keepComponent(m, seed);
  const r = Math.max(1, Math.round(Math.min(b.w, b.h) / 240));
  b = smoothMask(b, r);
  b = keepComponent(b, seed);
  const area = countOn(b);
  if (area < 12) return { outer: [], holes: [] };
  const holes = enclosedHoles(b, Math.max(20, area * 0.012));
  const solid = fillHoles(b);
  const raw = traceContour(solid);
  if (raw.length < 8) return { outer: [], holes: [] };
  const outerLen = perimeter(raw);
  const outer = resample(smoothPolyline(raw, Math.max(1, Math.round(raw.length / 120)), 2), points);
  const holeLoops: V2[][] = [];
  for (const hm of holes) {
    const hr = traceContour(hm);
    if (hr.length < 8) continue;
    const n = Math.max(16, Math.round((points * perimeter(hr)) / outerLen));
    holeLoops.push(resample(smoothPolyline(hr, Math.max(1, Math.round(hr.length / 60)), 2), n));
  }
  return { outer, holes: holeLoops };
}

/** Full pipeline: raw confidence mask → clean outline in mask pixel coordinates. */
export function maskToContour(m: BinMask, seed?: V2, points = 110): V2[] {
  let b = keepComponent(m, seed);
  b = fillHoles(b);
  const r = Math.max(1, Math.round(Math.min(b.w, b.h) / 240));
  b = smoothMask(b, r);
  b = keepComponent(b, seed);
  if (countOn(b) < 12) return [];
  const raw = traceContour(b);
  if (raw.length < 8) return [];
  const sm = smoothPolyline(raw, Math.max(1, Math.round(raw.length / 120)), 2);
  return resample(sm, points);
}
