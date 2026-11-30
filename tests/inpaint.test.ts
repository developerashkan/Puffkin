import { describe, expect, it } from 'vitest';
import { inpaint } from '../src/fx/inpaint';

function scene(w: number, h: number) {
  // wall (light) above y = 30, table (brown) below; a red object in the middle
  const data = new Uint8ClampedArray(w * h * 4);
  const hole = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const table = y >= 30;
    data[i] = table ? 120 : 210; data[i + 1] = table ? 80 : 215; data[i + 2] = table ? 50 : 220; data[i + 3] = 255;
    if (x >= 25 && x < 45 && y >= 15 && y < 45) { data[i] = 255; data[i + 1] = 0; data[i + 2] = 0; hole[y * w + x] = 1; }
  }
  return { img: { width: w, height: h, data }, hole };
}

describe('inpaint', () => {
  it('removes the object and continues the wall/table seam', () => {
    const { img, hole } = scene(70, 60);
    const out = inpaint(img, hole);
    const px = (x: number, y: number) => [...out.data.slice((y * 70 + x) * 4, (y * 70 + x) * 4 + 4)];
    const wall = px(35, 20), table = px(35, 40);
    expect(wall[0]).toBeGreaterThan(180); // no red left, wall colour
    expect(Math.abs(wall[0] - wall[1])).toBeLessThan(25);
    expect(table[0]).toBeGreaterThan(95); expect(table[0]).toBeLessThan(145); // table brown
    expect(table[1]).toBeLessThan(105);
    expect(wall[3]).toBe(255);
    expect(px(5, 5)[3]).toBe(0); // far outside: untouched (transparent patch)
  });

  it('fills holes touching the border', () => {
    const w = 30, h = 20;
    const data = new Uint8ClampedArray(w * h * 4).fill(100);
    const hole = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < 8; x++) hole[y * w + x] = 1;
    const out = inpaint({ width: w, height: h, data }, hole);
    expect(out.data[(10 * w + 2) * 4]).toBeGreaterThan(80);
  });
});
