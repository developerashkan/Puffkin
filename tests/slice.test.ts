import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildBody } from '../src/creature/body';
import { sliceBody } from '../src/fx/slice';

const circle = Array.from({ length: 90 }, (_, i) => ({ x: Math.cos((i / 90) * Math.PI * 2), y: Math.sin((i / 90) * Math.PI * 2) * 1.2 }));

function openEdges(idx: Uint32Array, pos: Float32Array) {
  // weld by position (cap vertices are separate copies of the rim)
  const key = (i: number) => `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`;
  const edges = new Map<string, number>();
  for (let t = 0; t < idx.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = key(idx[t + k]), b = key(idx[t + ((k + 1) % 3)]);
    if (a === b) continue;
    const e = a < b ? `${a}|${b}` : `${b}|${a}`;
    edges.set(e, (edges.get(e) ?? 0) + 1);
  }
  return [...edges.values()].filter((v) => v !== 2).length;
}

describe('slicing a creature', () => {
  const body = buildBody(circle, (x, y) => [x, y]);

  it('a horizontal cut gives a top (eyes) and a bottom (legs), both closed', () => {
    const halves = sliceBody(body, new THREE.Vector3(0, 1, 0), -0.45)!;
    expect(halves).not.toBeNull();
    const [top, bottom] = halves;
    expect(top.hasEyes).toBe(true);
    expect(top.hasLegs).toBe(false);
    expect(bottom.hasLegs).toBe(true);
    for (const h of halves) {
      expect(h.body.capStart).toBeLessThan(h.body.indices.length); // has a cap
      expect(openEdges(h.body.indices, h.body.positions)).toBe(0);
    }
  });

  it('a vertical cut splits the legs one per half', () => {
    const [a, b] = sliceBody(body, new THREE.Vector3(1, 0, 0), 0)!;
    expect(a.body.anatomy.hips.length).toBe(1);
    expect(b.body.anatomy.hips.length).toBe(1);
    expect(a.body.anatomy.eyes.length + b.body.anatomy.eyes.length).toBe(2);
  });

  it('a cut that misses the body returns null', () => {
    expect(sliceBody(body, new THREE.Vector3(0, 1, 0), 5)).toBeNull();
  });
});
