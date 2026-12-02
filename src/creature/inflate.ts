import Delaunator from 'delaunator';
import type { V2 } from '../util/math';
import { distToPolygon, perimeter, pointInPolygon, polygonArea } from './contour';

/**
 * Teddy-style "balloon" inflation of a 2D outline into a closed 3D mesh.
 * The outline is triangulated together with an interior grid (Delaunay), then each vertex is
 * pushed out along ±z by a circular profile of its distance to the outline. Front and back
 * share the rim vertices, so the result is watertight and shades smoothly.
 *
 * Input contour: world units, y up. Runs in a few milliseconds for ~1500 vertices.
 */
export interface InflateOptions {
  /** Texture coordinates for a point on the flat outline. */
  uvOf: (x: number, y: number) => [number, number];
  /** 1 = sphere-like cross-section; lower = flatter. */
  roundness?: number;
  /** Back side depth relative to the front. */
  backScale?: number;
  /** Interior grid spacing relative to the rim spacing. */
  density?: number;
  /** Cross-section exponent: 2 = round, higher = flatter top and steeper sides. */
  profilePower?: number;
  /** Real holes in the shape (e.g. a mug handle), as closed loops. */
  holes?: V2[][];
  /**
   * Optional 0..1 relief (e.g. from a monocular depth map): parts nearer the camera bulge more,
   * recessed parts stay flatter, so the body follows the real object's 3D form.
   */
  relief?: (x: number, y: number) => number;
  /**
   * What kind of object this is, for a cross-section that matches it: a mug is a cylinder (round
   * across, upright sides, rounded rim), a phone or book a thin slab with bevelled edges, a watch a
   * low disc; 'blob' is the plump balloon default, 'round' a near-sphere.
   */
  shape?: 'cylinder' | 'slab' | 'disc' | 'round' | 'blob';
}

export interface InflateResult {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /** Vertices 0..frontCount-1 are front/rim; per-vertex unit height (0 on rim, 1 at the thickest point). */
  heights: Float32Array;
  rimCount: number;
  frontCount: number;
  maxDist: number;
  maxHeight: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  contour: V2[];
  /** Height of the front surface above the z=0 plane at (x, y); 0 outside. */
  heightAt: (x: number, y: number) => number;
  /** Distance to the outline at (x, y). */
  distAt: (x: number, y: number) => number;
}

export function inflate(contourIn: readonly V2[], opts: InflateOptions): InflateResult {
  const roundness = opts.roundness ?? 0.9;
  const backScale = opts.backScale ?? 0.75;
  const contour = polygonArea(contourIn) < 0 ? contourIn.slice().reverse() : contourIn.slice();
  // Holes run clockwise so "left of the outline" always points into the material.
  const holes = (opts.holes ?? []).filter((h) => h.length >= 3).map((h) => (polygonArea(h) > 0 ? h.slice().reverse() : h.slice()));
  const loops = [contour, ...holes];
  const inside = (p: V2) => pointInPolygon(p, contour) && !holes.some((h) => pointInPolygon(p, h));
  const distTo = (p: V2) => { let d = distToPolygon(p, contour); for (const h of holes) d = Math.min(d, distToPolygon(p, h)); return d; };

  const n = loops.reduce((s, l) => s + l.length, 0); // rim vertex count (outer + holes)
  const loopOf = new Int32Array(n), idxIn = new Int32Array(n), loopLen: number[] = loops.map((l) => l.length);
  { let k = 0; loops.forEach((l, li) => l.forEach((_, i) => { loopOf[k] = li; idxIn[k] = i; k++; })); }
  const rimStep = perimeter(contour) / contour.length;
  const spacing = rimStep * (opts.density ?? 1.0);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of contour) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }

  const pts: V2[] = loops.flat();
  const dists: number[] = new Array(n).fill(0);
  // Two structured rings just inside every rim: where the profile is steepest, an orderly band of
  // triangles gives a smooth silhouette and clean shading instead of a lumpy edge.
  const rings = [0.42, 1.0];
  for (const loop of loops) {
    const m = loop.length;
    const step = perimeter(loop) / m;
    for (const f of rings) {
      for (let i = 0; i < m; i++) {
        const a = loop[(i - 1 + m) % m], b = loop[(i + 1) % m];
        let nx = -(b.y - a.y), ny = b.x - a.x; // left normal = into the material
        const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
        const off = Math.min(step, rimStep) * f;
        const p = { x: loop[i].x + nx * off, y: loop[i].y + ny * off };
        if (!inside(p)) continue;
        const d = distTo(p);
        if (d < off * 0.8) continue; // too thin here
        pts.push(p); dists.push(d);
      }
    }
  }
  // Interior samples on a hex grid, kept clear of the rim bands
  let row = 0;
  for (let y = minY + spacing * 0.5; y < maxY; y += spacing * 0.866, row++) {
    const off = row % 2 ? spacing * 0.5 : 0;
    for (let x = minX + off; x < maxX; x += spacing) {
      const p = { x, y };
      if (!inside(p)) continue;
      const d = distTo(p);
      if (d < spacing * 1.45) continue;
      pts.push(p); dists.push(d);
    }
  }
  let maxDist = 1e-6;
  for (const d of dists) if (d > maxDist) maxDist = d;
  const R = maxDist;
  const kind = opts.shape ?? 'blob';
  // Super-elliptic cross-section: steep sides and a fuller top read as a solid, plump object
  // rather than a flat pillow (p = 2 would be a circle).
  const pw = kind === 'round' ? 2.0 : opts.profilePower ?? 2.6;
  const profile = (d: number) => {
    const t = Math.min(1, d / R);
    return Math.pow(Math.max(0, 1 - Math.pow(1 - t, pw)), 1 / pw);
  };
  const circ = (t: number) => { const u = Math.min(1, Math.max(0, t)); return Math.sqrt(Math.max(0, 1 - (1 - u) * (1 - u))); };
  const maxDim = Math.max(maxX - minX, maxY - minY);

  const edges: [V2, V2][] = [];
  for (const l of loops) for (let i = 0; i < l.length; i++) edges.push([l[i], l[(i + 1) % l.length]]);
  // A cylinder's body: at each height the widest run, cleaned of whatever sticks out of it (a
  // handle merges with the wall where it is attached, which must not make the mug wider there).
  const ROWS = 64;
  let cyl: { a: Float32Array; b: Float32Array; R: number } | null = null;
  if (kind === 'cylinder') {
    const ra = new Float32Array(ROWS), rb = new Float32Array(ROWS);
    for (let k = 0; k < ROWS; k++) {
      const y = minY + ((k + 0.5) / ROWS) * (maxY - minY), xs: number[] = [];
      for (const [a, b] of edges) if ((a.y > y) !== (b.y > y)) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      xs.sort((p, q) => p - q);
      let w = 0; ra[k] = rb[k] = (minX + maxX) / 2;
      for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > w) { w = xs[i + 1] - xs[i]; ra[k] = xs[i]; rb[k] = xs[i + 1]; }
    }
    // straight walls: a robust line through each side (the handle's rows are outliers)
    const line = (v: Float32Array) => {
      let best = { c: Infinity, p: v[ROWS >> 1], q: v[ROWS >> 1] };
      for (let i = 4; i < ROWS - 4; i += 3) for (let j = i + 12; j < ROWS - 4; j += 3) {
        const sl = (v[j] - v[i]) / (j - i), p = v[i] - sl * i; let c = 0;
        for (let k = 4; k < ROWS - 4; k++) c += Math.min(0.06 * maxDim, Math.abs(v[k] - (p + sl * k)));
        if (c < best.c) best = { c, p, q: sl };
      }
      return best;
    };
    const la = line(ra), lb = line(rb), tol = maxDim * 0.035;
    for (let k = 0; k < ROWS; k++) {
      const wa = la.p + la.q * k, wb = lb.p + lb.q * k;
      // follow a real narrowing (a bottle's neck), ignore widening
      ra[k] = ra[k] < wa + tol ? wa : ra[k]; rb[k] = rb[k] > wb - tol ? wb : rb[k];
    }
    for (let it = 0; it < 3; it++) for (const v of [ra, rb]) { const c = v.slice(); for (let k = 1; k < ROWS - 1; k++) v[k] = (c[k - 1] + 2 * c[k] + c[k + 1]) / 4; }
    let Rm = 0; for (let k = 0; k < ROWS; k++) Rm = Math.max(Rm, (rb[k] - ra[k]) / 2);
    cyl = { a: ra, b: rb, R: Rm };
  }
  /** Absolute front height above z = 0 at (x, y), d = distance to the outline. */
  const relW = (x: number, y: number) => (opts.relief ? 0.45 + 0.75 * Math.max(0, Math.min(1, opts.relief(x, y))) : 1);
  const absHeight = (x: number, y: number, d: number): number => {
    if (d <= 0) return 0;
    switch (kind) {
      case 'cylinder': {
        // round across the body, upright walls, softly rounded rims; what sticks out is a tube
        const t = Math.max(0, Math.min(ROWS - 1.001, ((y - minY) / (maxY - minY)) * ROWS - 0.5)), k = Math.floor(t), f = t - k;
        const xa = cyl!.a[k] * (1 - f) + cyl!.a[k + 1] * f, xb = cyl!.b[k] * (1 - f) + cyl!.b[k + 1] * f;
        const r = Math.max(1e-6, (xb - xa) / 2), u = (x - (xa + xb) / 2) / r;
        const body = Math.abs(u) < 1 ? r * Math.sqrt(1 - u * u) : 0;
        const rim = circ(Math.min(y - minY, maxY - y) / Math.max(1e-6, cyl!.R * 0.16));
        const tube = circ(d / Math.max(1e-6, Math.min(R, cyl!.R * 0.3))) * Math.min(R, cyl!.R * 0.3);
        return Math.max(body * (0.55 + 0.45 * rim) * Math.min(1, d / (rimStep * 0.25)), Math.abs(u) > 0.97 ? Math.min(tube, d * 1.4) : 0, Math.min(d, tube) * 0.5);
      }
      case 'slab': {
        // flat faces, softly bevelled edges; thin like the real thing but still a body
        const H = Math.min(R * 0.55, maxDim * 0.075 + R * 0.12);
        return H * circ(d / (H * 1.25));
      }
      case 'disc': {
        const H = Math.min(R * 0.5, R * 0.3 + maxDim * 0.02);
        return H * (0.85 * circ(d / (H * 1.5)) + 0.15 * profile(d));
      }
      case 'round': return profile(d) * R * 1.0 * (opts.relief ? 0.8 + 0.25 * relW(x, y) / 1.2 : 1);
      default: return profile(d) * R * roundness * relW(x, y);
    }
  };
  const back = kind === 'blob' ? backScale : kind === 'round' ? 0.95 : 1;
  let maxHeight = 1e-6;
  const absH = dists.map((d, i) => (i < n ? 0 : absHeight(pts[i].x, pts[i].y, d)));
  for (const h of absH) if (h > maxHeight) maxHeight = h;

  const coords = new Float64Array(pts.length * 2);
  pts.forEach((p, i) => { coords[2 * i] = p.x; coords[2 * i + 1] = p.y; });
  const del = new Delaunator(coords);
  const tri = del.triangles;

  const isRimEdge = (a: number, b: number) => {
    if (a >= n || b >= n || loopOf[a] !== loopOf[b]) return false;
    const d = Math.abs(idxIn[a] - idxIn[b]);
    return d === 1 || d === loopLen[loopOf[a]] - 1;
  };
  const edgeInside = (a: number, b: number) => {
    if (isRimEdge(a, b)) return true;
    const m = { x: (pts[a].x + pts[b].x) / 2, y: (pts[a].y + pts[b].y) / 2 };
    return inside(m);
  };

  const front: number[] = [];
  for (let t = 0; t < tri.length; t += 3) {
    let a = tri[t], b = tri[t + 1], c = tri[t + 2];
    const cx = (pts[a].x + pts[b].x + pts[c].x) / 3, cy = (pts[a].y + pts[b].y + pts[c].y) / 3;
    if (!inside({ x: cx, y: cy })) continue;
    if (!edgeInside(a, b) || !edgeInside(b, c) || !edgeInside(c, a)) continue;
    const area = (pts[b].x - pts[a].x) * (pts[c].y - pts[a].y) - (pts[c].x - pts[a].x) * (pts[b].y - pts[a].y);
    if (Math.abs(area) < 1e-12) continue;
    if (area < 0) { const s = b; b = c; c = s; } // CCW → normal +z
    front.push(a, b, c);
  }

  // Vertex layout: [0, P) front (rim + interior), [P, P + interiorCount) back interior
  const P = pts.length;
  const interior = P - n;
  const total = P + interior;
  const positions = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const heights = new Float32Array(total);
  for (let i = 0; i < P; i++) {
    const h = absH[i] / maxHeight;
    heights[i] = h;
    positions[3 * i] = pts[i].x; positions[3 * i + 1] = pts[i].y; positions[3 * i + 2] = h * maxHeight;
    const [u, v] = opts.uvOf(pts[i].x, pts[i].y);
    uvs[2 * i] = u; uvs[2 * i + 1] = v;
    if (i >= n) {
      const j = P + (i - n);
      heights[j] = -h;
      positions[3 * j] = pts[i].x; positions[3 * j + 1] = pts[i].y; positions[3 * j + 2] = -h * maxHeight * back;
      uvs[2 * j] = u; uvs[2 * j + 1] = v;
    }
  }
  const backIdx = (i: number) => (i < n ? i : P + (i - n));
  const indices = new Uint32Array(front.length * 2);
  indices.set(front, 0);
  for (let t = 0; t < front.length; t += 3) {
    indices[front.length + t] = backIdx(front[t]);
    indices[front.length + t + 1] = backIdx(front[t + 2]);
    indices[front.length + t + 2] = backIdx(front[t + 1]);
  }

  const distAt = (x: number, y: number) => (inside({ x, y }) ? distTo({ x, y }) : 0);
  return {
    positions, uvs, indices, heights, rimCount: n, frontCount: P, maxDist, maxHeight,
    bounds: { minX, maxX, minY, maxY }, contour,
    distAt,
    heightAt: (x, y) => absHeight(x, y, distAt(x, y)),
  };
}

/** Where eyes, mouth, legs and arms go on an inflated outline. */
export interface Anatomy {
  eyes: { x: number; y: number; z: number }[];
  eyeR: number;
  mouth: { x: number; y: number; z: number };
  hips: { x: number; y: number }[];
  shoulders: { x: number; y: number; side: -1 | 1 }[];
  legLen: number;
  armLen: number;
}

export function placeAnatomy(r: InflateResult): Anatomy {
  const { minX, maxX, minY, maxY } = r.bounds;
  const W = maxX - minX, H = maxY - minY;
  const size = Math.max(W, H);

  // Eyes: the thickest spot in the upper part of the body
  let best = { x: (minX + maxX) / 2, y: minY + H * 0.65, d: 0 };
  const steps = 28;
  for (let iy = 0; iy <= steps; iy++) {
    const y = minY + H * (0.45 + 0.45 * (iy / steps));
    for (let ix = 0; ix <= steps; ix++) {
      const x = minX + W * (ix / steps);
      const d = r.distAt(x, y);
      // prefer higher spots a little
      const score = d * (1 + 0.25 * ((y - minY) / H));
      if (score > best.d * (1 + 0.25 * ((best.y - minY) / H))) best = { x, y, d };
    }
  }
  let eyeR = Math.min(best.d * 0.42, size * 0.16);
  eyeR = Math.max(eyeR, size * 0.05);
  let sep = eyeR * 1.15;
  for (let k = 0; k < 10; k++) {
    const okL = r.distAt(best.x - sep, best.y) > eyeR * 0.55;
    const okR = r.distAt(best.x + sep, best.y) > eyeR * 0.55;
    if (okL && okR) break;
    eyeR *= 0.88; sep = eyeR * 1.15;
  }
  const eyes = [-1, 1].map((s) => {
    const x = best.x + s * sep, y = best.y;
    return { x, y, z: r.heightAt(x, y) };
  });
  const my = best.y - eyeR * 1.9;
  const mouth = { x: best.x, y: my, z: r.heightAt(best.x, my) };

  // Legs: widest horizontal run near the bottom
  const legY = minY + H * 0.12;
  let runA = 0, runB = 0, curA = NaN;
  for (let i = 0; i <= 60; i++) {
    const x = minX + (W * i) / 60;
    const inside = r.distAt(x, legY) > 0;
    if (inside && Number.isNaN(curA)) curA = x;
    if ((!inside || i === 60) && !Number.isNaN(curA)) {
      if (x - curA > runB - runA) { runA = curA; runB = x; }
      curA = NaN;
    }
  }
  if (runB - runA < 1e-6) { runA = minX + W * 0.3; runB = maxX - W * 0.3; }
  const span = runB - runA;
  const hips = [
    { x: runA + span * 0.28, y: legY },
    { x: runB - span * 0.28, y: legY },
  ];

  // Arms: outermost points at ~45% height
  const armY = minY + H * 0.42;
  let left = (minX + maxX) / 2, right = left;
  for (let i = 0; i <= 80; i++) {
    const x = minX + (W * i) / 80;
    if (r.distAt(x, armY) > 0) { left = Math.min(left, x); right = Math.max(right, x); }
  }
  const shoulders = [
    { x: left + W * 0.04, y: armY, side: -1 as const },
    { x: right - W * 0.04, y: armY, side: 1 as const },
  ];
  return {
    eyes, eyeR, mouth, hips, shoulders,
    legLen: Math.max(0.22, Math.min(0.6, H * 0.32)) ,
    armLen: Math.max(0.2, Math.min(0.5, H * 0.3)),
  };
}
