import { FaceLandmarker } from '@mediapipe/tasks-vision';
import { pullPushFill, smoothSurface } from '../vision/buildCore';
import type { VisionClient } from '../vision/client';
import { buildSkull, faceTriangles, headFrame, insetOval, OVAL, toHead, toImage, type Frame, type P3, type Skull } from './head';

/** Everything needed to dress a mini-you, taken from one good frame. */
export interface Scan {
  face: P3[]; tris: Uint32Array; skull: Skull;
  faceUv: Float32Array; skullUv: Float32Array;
  /** Head photo (background removed and filled) and chest photo, as they look in the mirror. */
  headTex: HTMLCanvasElement; shirtTex: HTMLCanvasElement;
  /** Where the face turns sideways the photo is smeared: 0..1 plain colour, and whether that is hair. */
  faceMix: Float32Array;
  skin: [number, number, number]; hair: [number, number, number]; shirt: [number, number, number];
  bald: boolean; ears: [boolean, boolean]; longHair: [number, number];
  quality: number;
  frame: Frame;
}

const T = 256;
const med = (a: number[]) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1] ?? 0; };
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function landmarksPx(lm: number[], W: number, H: number): P3[] {
  const p: P3[] = [];
  for (let i = 0; i < 468; i++) p.push([lm[i * 3] * W, -lm[i * 3 + 1] * H, -lm[i * 3 + 2] * W]);
  return p;
}

/** Square around head and chest, raw px. */
export function cropFor(face: { x: number; y: number; w: number; h: number }, W: number, H: number) {
  const side = Math.min(Math.max(W, H), Math.max(face.w * W, face.h * H) * 4.2);
  return { x: (face.x + face.w / 2) * W - side / 2, y: (face.y + face.h / 2) * H - side * 0.36, side };
}

/** One frame (already cropped to a square canvas) → scan, or null if the face isn't usable. */
export async function scanFrame(cv: HTMLCanvasElement, vision: VisionClient, force?: { ears?: boolean; bald?: boolean }): Promise<Scan | null> {
  const S = cv.width;
  const r = await vision.mesh(await createImageBitmap(cv), true);
  if (!r?.lm || !r.mask) return null;
  const p = landmarksPx(r.lm, S, S);
  const f = headFrame(p);
  const face = p.map((q) => toHead(f, q));
  const m = r.mask;
  const isPerson = (x: number, y: number) => { const X = Math.floor((x / S) * m.w), Y = Math.floor((y / S) * m.h); return X >= 0 && Y >= 0 && X < m.w && Y < m.h && m.data[Y * m.w + X] > 0.6; };
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  const px = g.getImageData(0, 0, S, S).data;
  const at = (h: P3): { x: number; y: number; c: [number, number, number]; inside: boolean } => {
    const q = toImage(f, h), x = q[0], y = -q[1];
    const i = (Math.max(0, Math.min(S - 1, Math.round(y))) * S + Math.max(0, Math.min(S - 1, Math.round(x)))) * 4;
    return { x, y, c: [px[i], px[i + 1], px[i + 2]], inside: isPerson(x, y) };
  };
  const colour = (pts: P3[]): [number, number, number] | null => {
    const c = pts.map(at).filter((q) => q.inside).map((q) => q.c);
    return c.length < 3 ? null : [med(c.map((q) => q[0])), med(c.map((q) => q[1])), med(c.map((q) => q[2]))];
  };
  // skin: cheeks; hair: just above and beside the face; shirt: chest
  const skin = colour([50, 280, 101, 330, 117, 346, 205, 425].map((i) => face[i])) ?? [224, 180, 150];
  const reach = (a: number) => {
    let last: number | null = null;
    for (let t = 0.35; t < 1.7; t += 0.02) { const h: P3 = [Math.cos(a) * t, 0.22 + Math.sin(a) * t, -0.25]; const q = at(h); if (q.x < 0 || q.y < 0 || q.x >= S || q.y >= S) break; if (q.inside) last = t; else if (last !== null) break; }
    return last;
  };
  const above: P3[] = [];
  for (const i of [10, 338, 109, 297, 67, 332, 103]) for (let k = 0.06; k < 0.4; k += 0.04) above.push([face[i][0] * 1.04, face[i][1] + k, -0.1]);
  const hairC = colour(above.filter((h) => { const R = reach(Math.atan2(h[1] - 0.22, h[0])); return R !== null && Math.hypot(h[0], h[1] - 0.22) < R - 0.03; }));
  const bald = force?.bald || !hairC || dist(hairC, skin) < 28;
  const hair: [number, number, number] = bald ? skin : hairC!;
  const near = (c: number[], to: number[], other: number[]) => dist(c, to) < dist(c, other);
  const ears = [-1, 1].map((s) => { if (force?.ears) return true; const c = colour([[s * 0.52, 0.02, -0.1], [s * 0.54, 0.06, -0.1], [s * 0.55, -0.04, -0.1], [s * 0.52, -0.1, -0.1]]); return !c || bald || near(c, skin, hair); }) as [boolean, boolean];
  const longHair = [-1, 1].map((s) => {
    if (bald || ears[s < 0 ? 0 : 1]) return 0;
    let len = 0;
    for (let y = -0.2; y > -1.5; y -= 0.05) {
      const c = colour([0.52, 0.56, 0.6, 0.64].map((x) => [s * x, y, -0.15] as P3));
      if (c && dist(c, hair) < 75 && near(c, hair, skin)) len = -y; else if (-y > len + 0.15) break;
    }
    return len;
  }) as [number, number];

  // --- head photo: the square around the head, everything that isn't head replaced from inside out
  const span = 2.5, cyH = 0.15;
  const c0 = toImage(f, [0, cyH, 0]), side = span / f.s;
  const hx = c0[0] - side / 2, hy = -c0[1] - side / 2;
  const headTex = document.createElement('canvas'); headTex.width = headTex.height = T;
  const hg = headTex.getContext('2d', { willReadFrequently: true })!;
  hg.drawImage(cv, hx, hy, side, side, 0, 0, T, T);
  const hd = hg.getImageData(0, 0, T, T);
  const trusted = new Uint8Array(T * T);
  const er = Math.ceil((T / span) * 0.035);
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const ix = hx + ((x + 0.5) / T) * side, iy = hy + ((y + 0.5) / T) * side;
    const e = (er / T) * side;
    trusted[y * T + x] = isPerson(ix, iy) && isPerson(ix - e, iy) && isPerson(ix + e, iy) && isPerson(ix, iy - e) && isPerson(ix, iy + e) ? 1 : 0;
  }
  for (let i = 0; i < T * T; i++) hd.data[i * 4 + 3] = 255;
  pullPushFill(hd.data, T, T, trusted);
  hg.putImageData(hd, 0, 0);

  // --- chest photo
  const shirtTex = document.createElement('canvas'); shirtTex.width = shirtTex.height = T;
  const sg = shirtTex.getContext('2d', { willReadFrequently: true })!;
  const sw = 2.2 / f.s, c1 = toImage(f, [0, -2.05, 0]);
  const sx = c1[0] - sw / 2, sy = -c1[1] - sw * 0.42;
  sg.drawImage(cv, sx, sy, sw, sw, 0, 0, T, T);
  const sd = sg.getImageData(0, 0, T, T), st = new Uint8Array(T * T);
  const cloth: number[][] = [];
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const ix = sx + ((x + 0.5) / T) * sw, iy = sy + ((y + 0.5) / T) * sw, i = (y * T + x) * 4;
    const c = [sd.data[i], sd.data[i + 1], sd.data[i + 2]];
    const e = sw * 0.02;
    const ok = ix >= 0 && iy >= 0 && ix < S && iy < S && isPerson(ix, iy) && isPerson(ix - e, iy) && isPerson(ix + e, iy) && dist(c, skin) > 34 && (bald || longHair[0] + longHair[1] === 0 || dist(c, hair) > 30);
    st[y * T + x] = ok ? 1 : 0;
    if (ok && (x + y) % 7 === 0) cloth.push(c);
  }
  const shirt: [number, number, number] = cloth.length > 40 ? [med(cloth.map((c) => c[0])), med(cloth.map((c) => c[1])), med(cloth.map((c) => c[2]))] : [70, 74, 84];
  for (let i = 0; i < T * T; i++) sd.data[i * 4 + 3] = 255;
  if (cloth.length > 40) { pullPushFill(sd.data, T, T, st); smoothSurface(sd.data, T, T); }
  else for (let i = 0; i < T * T; i++) { sd.data[i * 4] = shirt[0]; sd.data[i * 4 + 1] = shirt[1]; sd.data[i * 4 + 2] = shirt[2]; }
  sg.putImageData(sd, 0, 0);

  const skull = buildSkull({ face, reach, bald, covered: [!ears[0], !ears[1]] });
  const uvOf = (h: P3): [number, number] => { const q = toImage(f, h); return [(q[0] - hx) / side, 1 - (-q[1] - hy) / side]; };
  const faceUv = new Float32Array(468 * 2);
  face.forEach((h, i) => faceUv.set(uvOf(h), i * 2));
  insetOval(faceUv);
  const skullUv = new Float32Array((skull.positions.length / 3) * 2);
  for (let i = 0; i < skull.positions.length / 3; i++) skullUv.set(uvOf([skull.positions[i * 3], skull.positions[i * 3 + 1], skull.positions[i * 3 + 2]]), i * 2);
  // face normals (from the surface itself) say how well the camera saw each spot
  const tris = faceTriangles(FaceLandmarker.FACE_LANDMARKS_TESSELATION, face);
  const nz = new Float32Array(468), nn = new Float32Array(468);
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [face[tris[t]], face[tris[t + 1]], face[tris[t + 2]]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
    for (const i of [tris[t], tris[t + 1], tris[t + 2]]) { nz[i] += n[2]; nn[i] += l; }
  }
  const faceMix = new Float32Array(468 * 2);
  for (let i = 0; i < 468; i++) {
    const side = Math.abs(face[i][0]);
    const k = Math.max(0, Math.min(1, (0.62 - nz[i] / Math.max(1e-6, nn[i])) / 0.35)) * Math.max(0, Math.min(1, (side - 0.3) / 0.12));
    const c = at(face[i]).c;
    faceMix[i * 2] = k * 0.9; faceMix[i * 2 + 1] = !bald && near(c, hair, skin) ? 1 : 0;
  }
  const inMask = OVAL.filter((i) => { const q = at(face[i]); return q.inside; }).length / OVAL.length;
  return {
    face, tris, skull, faceMix, faceUv, skullUv, headTex, shirtTex, skin, hair, shirt, bald, ears, longHair,
    frame: f,
    quality: inMask * Math.max(0, 1 - Math.abs(f.yaw) * 1.6 - Math.abs(f.pitch) * 0.8) * Math.min(1, 1 / f.s / 70),
  };
}
export type { Frame };
