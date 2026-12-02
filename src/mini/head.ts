/**
 * A real 3D head from one camera frame: the player's own 478-point face surface, joined without a
 * seam to a skull whose outline follows the player's silhouette (hair included), plus ears and
 * long hair when they have them. Pure geometry, no DOM, no three.js.
 *
 * Head space: x right in the image, y up, z toward the viewer; the face is 1 wide (ear to ear) and
 * the origin sits between the ears. Head rotation in the photo is removed.
 */
export type P3 = [number, number, number];

/** Face outline, in order around the face (MediaPipe FACE_OVAL). */
export const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const STEPS = 22;
const CY = 0.22, BACK_Z = -0.72, MID_Z = -0.2;

const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: P3): P3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export interface Frame { o: P3; ex: P3; ey: P3; ez: P3; s: number; yaw: number; pitch: number }

/** Head pose and scale from landmarks already in pixels (x right, y up, z toward the viewer). */
export function headFrame(p: P3[]): Frame {
  const l = p[234], r = p[454];
  const o: P3 = [(l[0] + r[0]) / 2, (l[1] + r[1]) / 2, (l[2] + r[2]) / 2];
  const ex = norm(sub(r, l));
  const up = sub(p[10], p[152]);
  const ey = norm([up[0] - ex[0] * dot(up, ex), up[1] - ex[1] * dot(up, ex), up[2] - ex[2] * dot(up, ex)]);
  const ez = cross(ex, ey);
  return { o, ex, ey, ez, s: 1 / (Math.hypot(...sub(r, l)) || 1), yaw: Math.atan2(ez[0], ez[2]), pitch: Math.asin(Math.max(-1, Math.min(1, ez[1]))) };
}
export const toHead = (f: Frame, p: P3): P3 => { const d = sub(p, f.o); return [dot(d, f.ex) * f.s, dot(d, f.ey) * f.s, dot(d, f.ez) * f.s]; };
export const toImage = (f: Frame, h: P3): P3 => { const k = 1 / f.s; return [f.o[0] + (f.ex[0] * h[0] + f.ey[0] * h[1] + f.ez[0] * h[2]) * k, f.o[1] + (f.ex[1] * h[0] + f.ey[1] * h[1] + f.ez[1] * h[2]) * k, f.o[2] + (f.ex[2] * h[0] + f.ey[2] * h[1] + f.ez[2] * h[2]) * k]; };

export interface SkullInput {
  face: P3[];                                   // 468+ landmarks in head space
  /** How far the player's silhouette reaches from (0, CY) in a frontal direction (angle), or null. */
  reach: (angle: number) => number | null;
  bald: boolean;
  /** Hair covers the ear on that side (image left, right). */
  covered?: [boolean, boolean];
}
export interface Skull {
  positions: Float32Array; indices: Uint32Array;
  /** 0 = show the photo, 1 = plain hair / skin colour. */
  mix: Float32Array;
  /** 1 = hair, 0 = skin (for the plain colour). */
  hair: Float32Array;
  top: number; bottom: number;
}

/** Skull from the face outline round to the back of the head. First 36 vertices = the outline. */
export function buildSkull(inp: SkullInput): Skull {
  const n = OVAL.length;
  const ring = OVAL.map((i) => inp.face[i]);
  const ang = ring.map((p) => Math.atan2(p[1] - CY, p[0]));
  const r0 = ring.map((p) => Math.hypot(p[0], p[1] - CY));
  const w = ang.map((a) => smooth(-0.3, 0.25, Math.sin(a)));
  let R = ang.map((a, i) => {
    const base = r0[i] * 1.04;
    const s = w[i] > 0.02 ? inp.reach(a) : null;
    const up = Math.max(0, Math.sin(a));
    const guess = base + 0.06 + 0.22 * up;        // an ordinary skull with short hair
    const seen = s === null ? guess : Math.min(base + 0.12 + 0.4 * up, Math.max(base + 0.02 + 0.1 * up, s));
    return base * (1 - w[i]) + seen * w[i];
  });
  for (let k = 0; k < 4; k++) R = R.map((v, i) => (R[(i - 1 + n) % n] + 2 * v + R[(i + 1) % n]) / 4);

  const V = n * STEPS + 1;
  const positions = new Float32Array(V * 3), mix = new Float32Array(V), hair = new Float32Array(V);
  let top = -Infinity, bottom = Infinity;
  for (let j = 0; j < STEPS; j++) {
    const s = j / STEPS;
    for (let i = 0; i < n; i++) {
      const sm = 0.3 * w[i];                      // where the outline is widest
      let r: number, z: number;
      const z0 = ring[i][2], zm = z0 + (Math.min(z0 - 0.05, MID_Z) - z0) * w[i];
      if (s < sm) { const k = s / sm; const e = Math.sin((k * Math.PI) / 2); r = r0[i] + (R[i] - r0[i]) * e; z = z0 + (zm - z0) * (1 - Math.cos((k * Math.PI) / 2)); }
      else { const k = (s - sm) / (1 - sm); r = R[i] * (w[i] + (r0[i] / R[i]) * (1 - w[i])) * Math.pow(Math.max(0, Math.cos((k * Math.PI) / 2)), 0.85); z = zm + (BACK_Z - zm) * Math.sin((k * Math.PI) / 2); }
      const q = j * n + i;
      positions[q * 3] = Math.cos(ang[i]) * r; positions[q * 3 + 1] = CY + Math.sin(ang[i]) * r; positions[q * 3 + 2] = z;
      if (j === 0) positions.set(ring[i], q * 3);
      const y = positions[q * 3 + 1], zz = positions[q * 3 + 2];
      top = Math.max(top, y); bottom = Math.min(bottom, y);
      mix[q] = w[i] > 0.3 ? smooth(0.5, 1.0, s / Math.max(1e-3, sm)) : smooth(0, 0.08, s);
      const cov = inp.covered?.[Math.cos(ang[i]) < 0 ? 0 : 1] ? smooth(-0.8, -0.62, Math.sin(ang[i])) : 0;
      hair[q] = inp.bald ? 0 : Math.max(smooth(0.2, 0.6, w[i]), cov, smooth(-0.3, -0.5, zz) * smooth(-0.55, -0.3, y));
    }
  }
  const pole = n * STEPS;
  positions.set([0, CY, BACK_Z], pole * 3); mix[pole] = 1; hair[pole] = inp.bald ? 0 : 1;
  const idx: number[] = [];
  for (let j = 0; j < STEPS - 1; j++) for (let i = 0; i < n; i++) {
    const a = j * n + i, b = j * n + ((i + 1) % n), c = a + n, d = b + n;
    idx.push(a, b, c, b, d, c);
  }
  for (let i = 0; i < n; i++) idx.push((STEPS - 1) * n + i, (STEPS - 1) * n + ((i + 1) % n), pole);
  // the face outline may run either way round: make the first triangle point away from the centre
  const v = (k: number): P3 => [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]];
  let out = 0;
  for (let t = 0; t < idx.length; t += 3) { const A = v(idx[t]), B = v(idx[t + 1]), C = v(idx[t + 2]); const nn = cross(sub(B, A), sub(C, A)); out += dot(nn, [A[0], A[1] - CY, A[2] + 0.3]) > 0 ? 1 : -1; }
  if (out < 0) for (let t = 0; t < idx.length; t += 3) { const q = idx[t]; idx[t] = idx[t + 1]; idx[t + 1] = q; }
  return { positions, indices: Uint32Array.from(idx), mix, hair, top, bottom };
}

/** Triangles of the face surface from MediaPipe's edge list (three edges per triangle), facing the viewer. */
export function faceTriangles(edges: { start: number; end: number }[], p: P3[]): Uint32Array {
  const out: number[] = [];
  for (let k = 0; k + 2 < edges.length; k += 3) {
    const set = [...new Set([edges[k].start, edges[k].end, edges[k + 1].start, edges[k + 1].end, edges[k + 2].start, edges[k + 2].end])];
    if (set.length !== 3) continue;
    out.push(set[0], set[1], set[2]);
  }
  const fill = fillHoles(out);
  // one consistent winding: spread it from triangle to triangle, so folds (nostrils, lids) that
  // face away in the photo never turn into see-through holes
  const n = fill.length / 3, done = new Uint8Array(n), by = new Map<string, number[]>();
  const ek = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) { const e = ek(fill[t * 3 + k], fill[t * 3 + ((k + 1) % 3)]); (by.get(e) ?? by.set(e, []).get(e)!).push(t); }
  const stack = [0]; done[0] = 1;
  while (stack.length) {
    const t = stack.pop()!;
    for (let k = 0; k < 3; k++) {
      const a = fill[t * 3 + k], b = fill[t * 3 + ((k + 1) % 3)];
      for (const u of by.get(ek(a, b))!) {
        if (done[u]) continue;
        done[u] = 1; stack.push(u);
        for (let j = 0; j < 3; j++) if (fill[u * 3 + j] === a && fill[u * 3 + ((j + 1) % 3)] === b) { const q = fill[u * 3 + 1]; fill[u * 3 + 1] = fill[u * 3 + 2]; fill[u * 3 + 2] = q; break; }
      }
    }
  }
  let area = 0;
  for (let t = 0; t < n; t++) { const [a, b, c] = [p[fill[t * 3]], p[fill[t * 3 + 1]], p[fill[t * 3 + 2]]]; area += (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); }
  if (area < 0) for (let t = 0; t < n; t++) { const q = fill[t * 3 + 1]; fill[t * 3 + 1] = fill[t * 3 + 2]; fill[t * 3 + 2] = q; }
  return Uint32Array.from(fill);
}

/** Close every opening except the face outline (eyes, lips) with a fan. */
function fillHoles(tri: number[]): number[] {
  const loops = boundaryLoops(tri);
  const oval = new Set(OVAL);
  const out = tri.slice();
  for (const l of loops) {
    if (l.filter((i) => oval.has(i)).length > l.length / 2) continue;
    for (let k = 1; k + 1 < l.length; k++) out.push(l[0], l[k], l[k + 1]);
  }
  return out;
}

export function boundaryLoops(tri: ArrayLike<number>): number[][] {
  const cnt = new Map<string, [number, number, number]>();
  for (let t = 0; t < tri.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = tri[t + k], b = tri[t + ((k + 1) % 3)], key = a < b ? `${a},${b}` : `${b},${a}`;
    const e = cnt.get(key); if (e) e[2]++; else cnt.set(key, [a, b, 1]);
  }
  const adj = new Map<number, number[]>();
  for (const [a, b, c] of cnt.values()) if (c === 1) { (adj.get(a) ?? adj.set(a, []).get(a)!).push(b); (adj.get(b) ?? adj.set(b, []).get(b)!).push(a); }
  const seen = new Set<number>(), loops: number[][] = [];
  for (const s of adj.keys()) {
    if (seen.has(s)) continue;
    const l = [s]; seen.add(s);
    for (let cur = s; ;) { const nx = adj.get(cur)!.find((v) => !seen.has(v)); if (nx === undefined) break; seen.add(nx); l.push(nx); cur = nx; }
    if (l.length >= 3) loops.push(l);
  }
  return loops;
}

/** Pull the outline's texture points a little into the face so the wall behind never shows at the rim. */
export function insetOval(uv: Float32Array) {
  let cx = 0, cy = 0;
  for (const i of OVAL) { cx += uv[i * 2] / OVAL.length; cy += uv[i * 2 + 1] / OVAL.length; }
  for (const i of OVAL) { uv[i * 2] += (cx - uv[i * 2]) * 0.035; uv[i * 2 + 1] += (cy - uv[i * 2 + 1]) * 0.035; }
}
