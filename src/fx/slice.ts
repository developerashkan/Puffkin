import * as THREE from 'three';
import type { BodyData } from '../creature/body';
import type { Anatomy } from '../creature/inflate';

/**
 * Cuts a creature's watertight body mesh with a plane into two closed halves:
 * triangles are split along the plane, the cut loops are chained and triangulated into caps,
 * and the anatomy (eyes, mouth, legs, arms) goes with whichever half it is on.
 * Pure geometry; coordinates are the body's local space.
 */
export interface Half { body: BodyData; centre: THREE.Vector3; hasLegs: boolean; hasEyes: boolean }

export function sliceBody(src: BodyData, n: THREE.Vector3, d: number): [Half, Half] | null {
  const P = src.positions, U = src.uvs, I = src.indices;
  const nv = P.length / 3;
  const s = new Float32Array(nv);
  for (let i = 0; i < nv; i++) s[i] = n.x * P[i * 3] + n.y * P[i * 3 + 1] + n.z * P[i * 3 + 2] - d;

  class Side {
    pos: number[] = []; uv: number[] = []; idx: number[] = [];
    map = new Map<number, number>(); cut = new Map<string, number>();
    segs: [THREE.Vector3, THREE.Vector3][] = [];
    vert(i: number) {
      let j = this.map.get(i);
      if (j === undefined) { j = this.pos.length / 3; this.pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); this.uv.push(U[i * 2], U[i * 2 + 1]); this.map.set(i, j); }
      return j;
    }
    inter(a: number, b: number) {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      let j = this.cut.get(key);
      if (j === undefined) {
        const t = s[a] / (s[a] - s[b]);
        j = this.pos.length / 3;
        this.pos.push(P[a * 3] + (P[b * 3] - P[a * 3]) * t, P[a * 3 + 1] + (P[b * 3 + 1] - P[a * 3 + 1]) * t, P[a * 3 + 2] + (P[b * 3 + 2] - P[a * 3 + 2]) * t);
        this.uv.push(U[a * 2] + (U[b * 2] - U[a * 2]) * t, U[a * 2 + 1] + (U[b * 2 + 1] - U[a * 2 + 1]) * t);
        this.cut.set(key, j);
      }
      return j;
    }
    p(j: number) { return new THREE.Vector3(this.pos[j * 3], this.pos[j * 3 + 1], this.pos[j * 3 + 2]); }
  }
  const A = new Side(), B = new Side(); // A: s >= 0, B: s < 0
  for (let t = 0; t < I.length; t += 3) {
    const v = [I[t], I[t + 1], I[t + 2]];
    const pos = v.map((i) => s[i] >= 0);
    const np = pos.filter(Boolean).length;
    if (np === 3) { A.idx.push(A.vert(v[0]), A.vert(v[1]), A.vert(v[2])); continue; }
    if (np === 0) { B.idx.push(B.vert(v[0]), B.vert(v[1]), B.vert(v[2])); continue; }
    // the lone vertex is the one on the minority side; rotate so it comes first (keeps winding)
    const loneSide = np === 1;
    let k = pos.findIndex((x) => x === loneSide);
    const L = v[k], O1 = v[(k + 1) % 3], O2 = v[(k + 2) % 3];
    const lone = loneSide ? A : B, other = loneSide ? B : A;
    const l1 = lone.inter(L, O1), l2 = lone.inter(L, O2);
    lone.idx.push(lone.vert(L), l1, l2);
    const o1 = other.inter(L, O1), o2 = other.inter(L, O2);
    other.idx.push(o1, other.vert(O1), other.vert(O2), o1, other.vert(O2), o2);
    lone.segs.push([lone.p(l1), lone.p(l2)]);
    other.segs.push([other.p(o1), other.p(o2)]);
    k = 0;
  }
  if (A.idx.length < 9 || B.idx.length < 9) return null;

  // plane basis for the caps
  const e1 = new THREE.Vector3(1, 0, 0);
  if (Math.abs(n.dot(e1)) > 0.9) e1.set(0, 1, 0);
  e1.sub(n.clone().multiplyScalar(n.dot(e1))).normalize();
  const e2 = new THREE.Vector3().crossVectors(n, e1);

  const capOf = (side: Side, facing: 1 | -1) => {
    const capStart = side.idx.length;
    for (const loop of chainLoops(side.segs)) {
      if (loop.length < 3) continue;
      const flat = loop.map((p) => new THREE.Vector2(p.dot(e1), p.dot(e2)));
      const faces = THREE.ShapeUtils.triangulateShape(flat, []);
      const base = side.pos.length / 3;
      loop.forEach((p, i) => { side.pos.push(p.x, p.y, p.z); side.uv.push(flat[i].x * 1.6, flat[i].y * 1.6); });
      // winding: the cap must face away from the half (facing = -n for side A, +n for side B)
      const ccw = THREE.ShapeUtils.isClockWise(flat) ? -1 : 1;
      for (const f of faces) {
        if (ccw * facing > 0) side.idx.push(base + f[0], base + f[1], base + f[2]);
        else side.idx.push(base + f[0], base + f[2], base + f[1]);
      }
    }
    return capStart;
  };

  const build = (side: Side, facing: 1 | -1, keep: (p: THREE.Vector3) => boolean): Half => {
    const capStart = capOf(side, facing);
    const c = new THREE.Vector3();
    const nvs = side.pos.length / 3;
    for (let i = 0; i < nvs; i++) c.add(new THREE.Vector3(side.pos[i * 3], side.pos[i * 3 + 1], side.pos[i * 3 + 2]));
    c.divideScalar(Math.max(1, nvs));
    const positions = new Float32Array(side.pos.length);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < nvs; i++) {
      const x = side.pos[i * 3] - c.x, y = side.pos[i * 3 + 1] - c.y, z = side.pos[i * 3 + 2] - c.z;
      positions[i * 3] = x; positions[i * 3 + 1] = y; positions[i * 3 + 2] = z;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const a = src.anatomy;
    const sh = (p: { x: number; y: number; z?: number }) => ({ ...p, x: p.x - c.x, y: p.y - c.y, ...(p.z !== undefined ? { z: p.z - c.z } : {}) });
    const eyeIdx = a.eyes.map((e, i) => (keep(new THREE.Vector3(e.x, e.y, e.z)) ? i : -1)).filter((i) => i >= 0);
    const hips = a.hips.filter((h) => keep(new THREE.Vector3(h.x, h.y, 0)));
    const anatomy: Anatomy = {
      eyes: eyeIdx.map((i) => sh(a.eyes[i]) as { x: number; y: number; z: number }),
      eyeR: a.eyeR,
      mouth: sh(a.mouth) as { x: number; y: number; z: number },
      hips: hips.map((h) => sh(h)),
      shoulders: a.shoulders.filter((q) => keep(new THREE.Vector3(q.x, q.y, 0))).map((q) => ({ ...sh(q), side: q.side })),
      legLen: a.legLen, armLen: a.armLen,
    };
    return {
      body: {
        positions, uvs: new Float32Array(side.uv), indices: new Uint32Array(side.idx),
        bounds: { minX, maxX, minY, maxY }, maxHeight: src.maxHeight, anatomy,
        eyeGrads: eyeIdx.map((i) => src.eyeGrads[i] ?? { x: 0, y: 0 }), capStart,
        hasMouth: keep(new THREE.Vector3(a.mouth.x, a.mouth.y, a.mouth.z)),
      },
      centre: c, hasLegs: hips.length > 0, hasEyes: eyeIdx.length > 0,
    };
  };
  const sideOf = (p: THREE.Vector3) => n.dot(p) - d;
  return [build(A, -1, (p) => sideOf(p) >= 0), build(B, 1, (p) => sideOf(p) < 0)];
}

/** Chain unordered cut segments into closed loops (endpoints matched on a fine grid). */
export function chainLoops(segs: [THREE.Vector3, THREE.Vector3][]): THREE.Vector3[][] {
  const key = (p: THREE.Vector3) => `${Math.round(p.x * 1e4)},${Math.round(p.y * 1e4)},${Math.round(p.z * 1e4)}`;
  const adj = new Map<string, { p: THREE.Vector3; next: string[] }>();
  for (const [a, b] of segs) {
    const ka = key(a), kb = key(b);
    if (ka === kb) continue;
    if (!adj.has(ka)) adj.set(ka, { p: a, next: [] });
    if (!adj.has(kb)) adj.set(kb, { p: b, next: [] });
    adj.get(ka)!.next.push(kb); adj.get(kb)!.next.push(ka);
  }
  const used = new Set<string>();
  const loops: THREE.Vector3[][] = [];
  for (const start of adj.keys()) {
    if (used.has(start)) continue;
    const loop: THREE.Vector3[] = [];
    let cur = start, prev = '';
    for (let guard = 0; guard < 100000; guard++) {
      used.add(cur);
      const node = adj.get(cur)!;
      loop.push(node.p);
      const nxt = node.next.find((k) => k !== prev && !used.has(k));
      if (!nxt) break;
      prev = cur; cur = nxt;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}
