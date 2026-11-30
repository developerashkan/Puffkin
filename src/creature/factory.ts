import * as THREE from 'three';
import type { V2 } from '../util/math';
import { pick } from '../util/math';
import { carveHoles, dilate, downscale, erode, fillHoles, keepComponent, maskToShape, perimeter, pointInPolygon, polygonArea, resample, smoothPolyline, threshold } from './contour';
import { inpaint } from '../fx/inpaint';
import type { CreatureSpec } from './creature';
import type { Stage } from '../world/stage';
import type { Viewport } from '../world/viewport';

/** Inpainted background for where the real object stood (raw frame pixels). */
export interface Patch { x0: number; y0: number; canvas: HTMLCanvasElement }
export interface BuildExtra {
  patch?: Patch;
  /** World height of the surface the object stood on (when it was resting, not held). */
  floorY?: number;
}
export type BuildResult = { ok: true; spec: CreatureSpec; extra: BuildExtra } | { ok: false; reason: 'too-small' | 'too-big' | 'nothing' };

const MIN_SIZE = 0.9, MAX_SIZE = 3.0;

function sizeFactor(pts: V2[]) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const size = Math.max(maxX - minX, maxY - minY);
  const k = size > MAX_SIZE ? MAX_SIZE / size : size < MIN_SIZE ? MIN_SIZE / size : 1;
  return { k, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

function averageColor(img: ImageData): THREE.Color {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < img.data.length; i += 16) {
    if (img.data[i + 3] < 128) continue;
    r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++;
  }
  if (!n) return new THREE.Color('#ffb084');
  return new THREE.Color().setRGB(r / n / 255, g / n / 255, b / n / 255, THREE.SRGBColorSpace);
}

/** Grow the object's own colours outward so texture filtering at the rim never picks up background. */
function bleedColours(img: ImageData, inside: Uint8Array, iterations: number) {
  const { width: w, height: h, data } = img;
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

function thumbFrom(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const t = document.createElement('canvas');
  t.width = t.height = 96;
  const g = t.getContext('2d')!;
  const s = Math.min(88 / canvas.width, 88 / canvas.height);
  const w = canvas.width * s, h = canvas.height * s;
  g.drawImage(canvas, (96 - w) / 2, (96 - h) / 2, w, h);
  return t;
}

/**
 * Object cutout → creature spec.
 * @param conf confidence mask from the interactive segmenter (same size as the frame)
 * @param seed raw normalised point the user picked
 * @param handHulls raw normalised convex hulls of the hands (cut out of the object)
 */
export function specFromMask(
  conf: { w: number; h: number; data: Float32Array }, seed: V2, handHulls: V2[][],
  frame: HTMLVideoElement | HTMLCanvasElement, frameW: number, frameH: number, vp: Viewport, stage: Stage,
): BuildResult {
  let m = threshold(conf.data, conf.w, conf.h, 0.5);
  const seedPx = { x: seed.x * conf.w, y: seed.y * conf.h };
  // remove hands holding the object (unless the user is pointing at their own hand)
  for (const hull of handHulls) {
    const c = hull.reduce((a, p) => ({ x: a.x + p.x / hull.length, y: a.y + p.y / hull.length }), { x: 0, y: 0 });
    const big = hull.map((p) => ({ x: (c.x + (p.x - c.x) * 1.2) * conf.w, y: (c.y + (p.y - c.y) * 1.2) * conf.h }));
    if (pointInPolygon(seedPx, big)) continue;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of big) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
    for (let y = Math.max(0, Math.floor(minY)); y < Math.min(conf.h, Math.ceil(maxY)); y++)
      for (let x = Math.max(0, Math.floor(minX)); x < Math.min(conf.w, Math.ceil(maxX)); x++)
        if (pointInPolygon({ x, y }, big)) m.data[y * conf.w + x] = 0;
  }
  let small = downscale(m, 480);
  const f = conf.w / small.w;
  // recover openings the segmenter filled in (mug handles…) by comparing colours
  {
    const sc = document.createElement('canvas');
    sc.width = small.w; sc.height = small.h;
    const sg = sc.getContext('2d', { willReadFrequently: true })!;
    sg.drawImage(frame, 0, 0, small.w, small.h);
    small = carveHoles(keepComponent(small, { x: seedPx.x / f, y: seedPx.y / f }), sg.getImageData(0, 0, small.w, small.h).data);
  }
  const cleaned = erode(small, 1);
  const shape = maskToShape(cleaned, { x: seedPx.x / f, y: seedPx.y / f }, 150);
  const outline = shape.outer;
  if (outline.length < 10) return { ok: false, reason: 'nothing' };
  const frac = Math.abs(polygonArea(outline)) / (small.w * small.h);
  if (frac < 0.0015) return { ok: false, reason: 'too-small' };
  if (frac > 0.62) return { ok: false, reason: 'too-big' };

  // outline in raw frame pixels
  const rawPts = outline.map((p) => ({ x: (p.x * f * frameW) / conf.w, y: (p.y * f * frameH) / conf.h }));
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of rawPts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const pad = 4;
  x0 = Math.max(0, Math.floor(x0 - pad)); y0 = Math.max(0, Math.floor(y0 - pad));
  x1 = Math.min(frameW, Math.ceil(x1 + pad)); y1 = Math.min(frameH, Math.ceil(y1 + pad));
  const cw = Math.max(2, x1 - x0), ch = Math.max(2, y1 - y0);

  // texture: the real pixels of the object, alpha from the mask
  const tex = document.createElement('canvas');
  tex.width = cw; tex.height = ch;
  const g = tex.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(frame, x0, y0, cw, ch, 0, 0, cw, ch);
  const img = g.getImageData(0, 0, cw, ch);
  const inside = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const mx = Math.min(conf.w - 1, Math.floor(((x0 + x) / frameW) * conf.w));
    const my = Math.min(conf.h - 1, Math.floor(((y0 + y) / frameH) * conf.h));
    // a slightly stricter mask for colours: edge pixels are often half background
    inside[y * cw + x] = conf.data[my * conf.w + mx] > 0.7 ? 1 : 0;
  }
  const thumbImg = new ImageData(new Uint8ClampedArray(img.data), cw, ch);
  for (let i = 0; i < cw * ch; i++) if (!inside[i]) thumbImg.data[i * 4 + 3] = 0;
  const color = averageColor(thumbImg);
  const thumbSrc = document.createElement('canvas');
  thumbSrc.width = cw; thumbSrc.height = ch;
  thumbSrc.getContext('2d')!.putImageData(thumbImg, 0, 0);
  bleedColours(img, inside, 10);
  g.putImageData(img, 0, 0);

  // outline → world (z = 0 plane), centred and size-clamped
  const world = rawPts.map((p) => {
    const d = vp.toDisplay(p.x / frameW, p.y / frameH);
    const w = stage.screenToWorld(d.x, d.y, 0);
    return { x: w.x, y: w.y };
  });
  // keep the outline at the object's true size (the sticker must cover the real thing exactly);
  // small/large objects reach a playable size by growing while being inflated instead
  const { k: growTo, cx, cy } = sizeFactor(world);
  const k = 1;
  const contour = world.map((p) => ({ x: (p.x - cx) * k, y: (p.y - cy) * k }));
  const holes = shape.holes.map((loop) => loop.map((p) => {
    const d = vp.toDisplay((p.x * f) / conf.w, (p.y * f) / conf.h);
    const w = stage.screenToWorld(d.x, d.y, 0);
    return { x: w.x - cx, y: w.y - cy };
  }));
  const at = new THREE.Vector3(cx, cy, 0);
  const tmp = new THREE.Vector3();
  const uvOf = (lx: number, ly: number): [number, number] => {
    tmp.set(lx / k + cx, ly / k + cy, 0);
    const s = stage.worldToScreen(tmp);
    const r = vp.toRaw(s.x, s.y);
    return [(r.x * frameW - x0) / cw, 1 - (r.y * frameH - y0) / ch];
  };
  const texture = new THREE.CanvasTexture(tex);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;

  // Was the object resting on something, or held? A gripping hand overlapping it = held.
  const gripped = handHulls.some((hull) => hull.some((p) => p.x * frameW >= x0 && p.x * frameW <= x1 && p.y * frameH >= y0 && p.y * frameH <= y1));
  const extra: BuildExtra = {};
  if (!gripped) {
    let minY = Infinity;
    for (const p of contour) minY = Math.min(minY, p.y);
    extra.floorY = cy + minY;
    extra.patch = makePatch(conf, frame, frameW, frameH, x0, y0, x1, y1);
  }
  return { ok: true, spec: { contour, holes, texture, uvOf, at, color, source: 'object', thumb: thumbFrom(thumbSrc), growTo }, extra };
}

/** Inpaint the object's footprint so the real object seems to leave when the creature does. */
function makePatch(
  conf: { w: number; h: number; data: Float32Array }, frame: HTMLVideoElement | HTMLCanvasElement,
  frameW: number, frameH: number, bx0: number, by0: number, bx1: number, by1: number,
): Patch {
  const m = Math.round(Math.max(bx1 - bx0, by1 - by0) * 0.12) + 10;
  const x0 = Math.max(0, bx0 - m), y0 = Math.max(0, by0 - m);
  const x1 = Math.min(frameW, bx1 + m), y1 = Math.min(frameH, by1 + m);
  const w = x1 - x0, h = y1 - y0;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(frame, x0, y0, w, h, 0, 0, w, h);
  const img = g.getImageData(0, 0, w, h);
  // hole = object mask, grown a little so its soft edge and contact shadow go too
  let hole: BinMaskLike = { w, h, data: new Uint8Array(w * h) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const mx = Math.min(conf.w - 1, Math.floor(((x0 + x) / frameW) * conf.w));
    const my = Math.min(conf.h - 1, Math.floor(((y0 + y) / frameH) * conf.h));
    if (conf.data[my * conf.w + mx] > 0.15) hole.data[y * w + x] = 1;
  }
  // the inside of a handle goes too, so the whole footprint is rebuilt in one piece
  hole = dilate(fillHoles(hole), Math.max(6, Math.round(Math.max(w, h) / 28)));
  const out = inpaint({ width: w, height: h, data: img.data }, hole.data, 8, (x0 * 31 + y0) | 0);
  img.data.set(out.data);
  g.putImageData(img, 0, 0);
  return { x0, y0, canvas: c };
}
type BinMaskLike = { w: number; h: number; data: Uint8Array };

const PALETTES = [
  ['#ff4d8b', '#ffb084'], ['#b8a4ed', '#a4d4c5'], ['#e8b94a', '#ff6b5a'], ['#a4d4c5', '#e8b94a'], ['#ff6b5a', '#b8a4ed'],
];

/** Air drawing (display px, closed loop) → creature spec with a hand-drawn look. */
export function specFromStroke(stroke: V2[], stage: Stage): BuildResult {
  if (stroke.length < 8) return { ok: false, reason: 'nothing' };
  let pts = smoothPolyline(stroke, 2, 2);
  pts = resample(pts, 100);
  if (perimeter(pts) < 160 || Math.abs(polygonArea(pts)) < 2500) return { ok: false, reason: 'too-small' };
  const world = pts.map((p) => { const w = stage.screenToWorld(p.x, p.y, 0); return { x: w.x, y: w.y }; });
  const { k, cx, cy } = sizeFactor(world);
  const contour = world.map((p) => ({ x: (p.x - cx) * k, y: (p.y - cy) * k }));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of contour) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const sx = maxX - minX, sy = maxY - minY;

  const S = 512;
  const tex = document.createElement('canvas');
  tex.width = tex.height = S;
  const g = tex.getContext('2d', { willReadFrequently: true })!;
  const [c0, c1] = pick(PALETTES);
  const grad = g.createLinearGradient(0, 0, S * 0.4, S);
  grad.addColorStop(0, c0); grad.addColorStop(1, c1);
  g.fillStyle = grad; g.fillRect(0, 0, S, S);
  // doodle pattern: polka dots or stripes
  g.globalAlpha = 0.22; g.fillStyle = '#ffffff';
  if (Math.random() < 0.5) {
    for (let y = 0; y < S; y += 46) for (let x = (y / 46) % 2 ? 23 : 0; x < S; x += 46) { g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.fill(); }
  } else {
    g.lineWidth = 16; g.strokeStyle = '#ffffff';
    for (let i = -S; i < S * 2; i += 54) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + S, S); g.stroke(); }
  }
  g.globalAlpha = 1;
  const toTex = (p: V2) => ({ x: ((p.x - minX) / sx) * S, y: (1 - (p.y - minY) / sy) * S });
  g.lineWidth = 18; g.lineJoin = 'round'; g.strokeStyle = '#0a0a0a';
  g.beginPath();
  contour.forEach((p, i) => { const q = toTex(p); if (i) g.lineTo(q.x, q.y); else g.moveTo(q.x, q.y); });
  g.closePath(); g.stroke();
  const color = new THREE.Color(c0);
  const texture = new THREE.CanvasTexture(tex);
  texture.colorSpace = THREE.SRGBColorSpace;
  const uvOf = (x: number, y: number): [number, number] => [(x - minX) / sx, (y - minY) / sy];

  // thumbnail: the shape filled with the texture
  const th = document.createElement('canvas');
  th.width = th.height = 256;
  const tg = th.getContext('2d')!;
  tg.beginPath();
  contour.forEach((p, i) => { const q = toTex(p); if (i) tg.lineTo(q.x / 2, q.y / 2); else tg.moveTo(q.x / 2, q.y / 2); });
  tg.closePath(); tg.clip(); tg.drawImage(tex, 0, 0, 256, 256);
  return { ok: true, spec: { contour, texture, uvOf, at: new THREE.Vector3(cx, cy, 0), color, source: 'drawing', thumb: thumbFrom(th) }, extra: {} };
}
