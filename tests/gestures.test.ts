import { describe, expect, it } from 'vitest';
import { classifyPose, handSize, pinchPoint, pointTarget, convexHull } from '../src/input/gestures';
import { makeHand } from '../src/input/virtualHand';
import type { Pose } from '../src/input/gestures';

describe('pose classification', () => {
  const poses: Pose[] = ['open', 'point', 'fist', 'pinch'];
  for (const pose of poses) {
    for (const angle of [0, 0.6, -0.9, Math.PI / 2]) {
      for (const size of [40, 120]) {
        it(`${pose} at angle ${angle.toFixed(1)} size ${size}`, () => {
          const lm = makeHand(pose, 400, 300, size, angle);
          expect(classifyPose(lm, false).pose).toBe(pose);
        });
      }
    }
  }

  it('pinch has hysteresis', () => {
    const open = makeHand('open', 0, 0, 100);
    const pinch = makeHand('pinch', 0, 0, 100);
    // blend thumb tip toward index tip to land between the on/off thresholds
    const half = pinch.map((p, i) => (i === 4 ? { x: p.x - 38, y: p.y, z: 0 } : p));
    const r = classifyPose(half, false).pinchRatio;
    expect(r).toBeGreaterThan(0.3);
    expect(r).toBeLessThan(0.46);
    expect(classifyPose(half, false).pinching).toBe(false);
    expect(classifyPose(half, true).pinching).toBe(true);
    expect(classifyPose(open, true).pinching).toBe(false);
  });

  it('geometry helpers', () => {
    const lm = makeHand('point', 200, 200, 100);
    expect(handSize(lm)).toBeCloseTo(100, 0);
    const t = pointTarget(lm);
    expect(t.y).toBeLessThan(lm[8].y); // beyond the fingertip (upwards)
    const pp = pinchPoint(makeHand('pinch', 0, 0, 100));
    expect(Number.isFinite(pp.x)).toBe(true);
    const hull = convexHull([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 0.5, y: 0.5 }]);
    expect(hull.length).toBe(4);
  });
});
