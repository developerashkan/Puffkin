import * as THREE from 'three';
import type { V2 } from '../util/math';
import { pick } from '../util/math';
import { perimeter, polygonArea, resample, smoothPolyline } from './contour';
import { buildBody } from './body';
import type { CreatureSpec } from './creature';
import type { BuildPayload, HoleMap } from '../vision/buildCore';
import type { Stage } from '../world/stage';

export interface BuildExtra {
  /** Footprint of the real object (live-inpainted while its creature is away). */
  hole?: HoleMap;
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

function canvasFrom(w: number, h: number, data: Uint8ClampedArray): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(data), w, h), 0, 0);
  return c;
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

/** Worker build result → creature spec (only cheap texture setup happens on the main thread). */
export function specFromPayload(p: BuildPayload): BuildResult {
  if (!p.ok) return p;
  const texture = new THREE.CanvasTexture(canvasFrom(p.tex.w, p.tex.h, p.tex.data));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const color = new THREE.Color().setRGB(p.color[0], p.color[1], p.color[2], THREE.SRGBColorSpace);
  return {
    ok: true,
    spec: {
      body: p.body, texture, at: new THREE.Vector3(p.at.x, p.at.y, 0), color, source: 'object',
      thumb: thumbFrom(canvasFrom(p.thumb.w, p.thumb.h, p.thumb.data)), growTo: p.growTo, label: p.label,
    },
    extra: { hole: p.hole, floorY: p.floorY },
  };
}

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
  const body = buildBody(contour, (x, y) => [(x - minX) / sx, (y - minY) / sy]);

  const th = document.createElement('canvas');
  th.width = th.height = 256;
  const tg = th.getContext('2d')!;
  tg.beginPath();
  contour.forEach((p, i) => { const q = toTex(p); if (i) tg.lineTo(q.x / 2, q.y / 2); else tg.moveTo(q.x / 2, q.y / 2); });
  tg.closePath(); tg.clip(); tg.drawImage(tex, 0, 0, 256, 256);
  return { ok: true, spec: { body, texture, at: new THREE.Vector3(cx, cy, 0), color, source: 'drawing', thumb: thumbFrom(th), label: 'doodle' }, extra: {} };
}
