import { describe, expect, it } from 'vitest';
import { maskToContour, polygonArea, traceContour, threshold, keepComponent, fillHoles } from '../src/creature/contour';
import { inflate, placeAnatomy } from '../src/creature/inflate';

function discMask(w: number, h: number, cx: number, cy: number, r: number, hole = 0) {
  const a = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x - cx, y - cy);
    a[y * w + x] = d < r && d >= hole ? 0.9 : 0.05;
  }
  return a;
}

describe('mask → contour', () => {
  it('traces a disc with the right area', () => {
    const m = threshold(discMask(120, 100, 60, 50, 30), 120, 100);
    const c = traceContour(m);
    expect(c.length).toBeGreaterThan(100);
    expect(Math.abs(polygonArea(c))).toBeGreaterThan(Math.PI * 28 * 28 * 0.9);
  });

  it('keeps the component under the seed and fills holes', () => {
    const w = 200, h = 100;
    const a = discMask(w, h, 50, 50, 30, 10);
    const b = discMask(w, h, 150, 50, 20);
    for (let i = 0; i < a.length; i++) a[i] = Math.max(a[i], b[i]);
    const m = threshold(a, w, h);
    const k = fillHoles(keepComponent(m, { x: 150, y: 50 }));
    expect(k.data[50 * w + 150]).toBe(1);
    expect(k.data[50 * w + 50]).toBe(0);
    const k2 = fillHoles(keepComponent(m, { x: 50, y: 50 })); // seed in hole → nearest component, hole filled
    expect(k2.data[50 * w + 50]).toBe(1);
  });

  it('full pipeline yields an evenly sampled outline', () => {
    const c = maskToContour(threshold(discMask(160, 120, 80, 60, 40), 160, 120), { x: 80, y: 60 }, 90);
    expect(c.length).toBe(90);
    for (const p of c) expect(Math.hypot(p.x - 80, p.y - 60)).toBeGreaterThan(33);
  });

  it('handles an L-shaped (concave) object', () => {
    const w = 100, h = 100, a = new Float32Array(w * h);
    for (let y = 10; y < 90; y++) for (let x = 10; x < 90; x++) if (x < 40 || y > 60) a[y * w + x] = 1;
    const c = maskToContour(threshold(a, w, h), { x: 20, y: 20 });
    expect(c.length).toBeGreaterThan(50);
  });
});

describe('inflate', () => {
  const circle = Array.from({ length: 80 }, (_, i) => ({ x: Math.cos((i / 80) * Math.PI * 2), y: Math.sin((i / 80) * Math.PI * 2) }));

  it('makes a watertight balloon from a circle', () => {
    const r = inflate(circle, { uvOf: (x, y) => [x, y] });
    expect(r.indices.length % 3).toBe(0);
    // watertight: every edge shared by exactly two triangles
    const edges = new Map<string, number>();
    for (let t = 0; t < r.indices.length; t += 3) for (let k = 0; k < 3; k++) {
      const a = r.indices[t + k], b = r.indices[t + ((k + 1) % 3)];
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
    for (const v of edges.values()) expect(v).toBe(2);
    expect(r.maxHeight).toBeGreaterThan(0.75);
    expect(r.heightAt(0, 0)).toBeCloseTo(r.maxHeight, 1);
    expect(r.heightAt(2, 0)).toBe(0);
  });

  it('handles a concave star without triangles outside', () => {
    const star = Array.from({ length: 100 }, (_, i) => {
      const a = (i / 100) * Math.PI * 2, rr = i % 20 < 10 ? 1 : 0.45;
      return { x: Math.cos(a) * rr, y: Math.sin(a) * rr };
    });
    const r = inflate(star, { uvOf: () => [0, 0] });
    expect(r.indices.length).toBeGreaterThan(100);
  });

  it('keeps a real hole open (mug handle / donut) and stays watertight', () => {
    const hole = Array.from({ length: 30 }, (_, i) => ({ x: Math.cos((i / 30) * Math.PI * 2) * 0.35, y: Math.sin((i / 30) * Math.PI * 2) * 0.35 }));
    const r = inflate(circle, { uvOf: () => [0, 0], holes: [hole] });
    expect(r.distAt(0, 0)).toBe(0); // centre is empty
    expect(r.heightAt(0.67, 0)).toBeGreaterThan(0.1); // the ring has volume
    const edges = new Map<string, number>();
    for (let t = 0; t < r.indices.length; t += 3) for (let k = 0; k < 3; k++) {
      const a = r.indices[t + k], b = r.indices[t + ((k + 1) % 3)];
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
    for (const v of edges.values()) expect(v).toBe(2);
  });

  it('finds the hole of a ring mask', async () => {
    const { maskToShape } = await import('../src/creature/contour');
    const w = 120, h = 120, a = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = Math.hypot(x - 60, y - 60); if (d < 45 && d > 20) a[y * w + x] = 1; }
    const s = maskToShape(threshold(a, w, h), { x: 60, y: 25 });
    expect(s.outer.length).toBeGreaterThan(50);
    expect(s.holes.length).toBe(1);
  });

  it('carves a filled-in handle opening back out by colour', async () => {
    const { carveHoles, countOn } = await import('../src/creature/contour');
    const w = 120, h = 100;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      // background: wood brown; mug body: teal box; handle: teal ring on the left with brown inside
      let c = [150, 105, 70];
      const body = x >= 50 && x < 95 && y >= 20 && y < 85;
      const d = Math.hypot(x - 42, y - 50);
      const handleRing = d >= 10 && d < 17 && x < 52;
      const handleInside = d < 10 && x < 52;
      if (body || handleRing) c = [40, 125, 140];
      rgba.set([c[0], c[1], c[2], 255], i * 4);
      // the "segmenter" filled the handle inside
      if (body || handleRing || handleInside) mask[i] = 1;
    }
    const m = { w, h, data: mask };
    const out = carveHoles(m, rgba);
    expect(out.data[50 * w + 42]).toBe(0); // inside the handle is a hole now
    expect(out.data[50 * w + 70]).toBe(1); // body stays
    expect(countOn(m) - countOn(out)).toBeGreaterThan(200);
  });

  it('places two eyes and two legs inside the body', () => {
    const r = inflate(circle, { uvOf: () => [0, 0] });
    const a = placeAnatomy(r);
    expect(a.eyes.length).toBe(2);
    for (const e of a.eyes) { expect(r.distAt(e.x, e.y)).toBeGreaterThan(0); expect(e.y).toBeGreaterThan(-0.2); }
    expect(a.hips[0].x).toBeLessThan(a.hips[1].x);
    expect(a.mouth.y).toBeLessThan(a.eyes[0].y);
  });
});
