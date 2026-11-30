import { describe, expect, it } from 'vitest';
import { BladeSystem, sweptHitsCircle } from '../src/fx/blade';
import { HandManager } from '../src/input/hands';
import { makeHand } from '../src/input/virtualHand';
import type { Pose } from '../src/input/gestures';

function drive(poses: [Pose, number][], x = 400, y = 400, xs?: (t: number) => number) {
  const hm = new HandManager();
  const bs = new BladeSystem();
  const events: string[] = [];
  bs.onIgnite = () => events.push('ignite');
  bs.onRetract = () => events.push('retract');
  let t = 0;
  const dt = 1 / 60;
  for (const [pose, secs] of poses) {
    for (let k = 0; k < secs * 60; k++) {
      t += dt;
      hm.update([makeHand(pose, xs ? xs(t) : x, y, 80)], t, dt);
      bs.update(hm.hands, dt, t, 768);
    }
  }
  return { bs, events };
}

describe('light blade', () => {
  it('ignites when a fist flicks into a pointing finger', () => {
    const { bs, events } = drive([['open', 0.3], ['fist', 0.4], ['point', 0.5]]);
    expect(events).toEqual(['ignite']);
    const b = bs.blades.get(0)!;
    expect(b.ext).toBe(1);
    expect(b.tip.y).toBeLessThan(b.base.y - 200); // extends up from the fingertip
  });

  it('does not ignite from plain pointing', () => {
    const { events } = drive([['open', 0.3], ['point', 1]]);
    expect(events).toEqual([]);
  });

  it('does not ignite if the fist was too long ago', () => {
    const { events } = drive([['fist', 0.4], ['none', 1.0], ['point', 0.5]]);
    expect(events).toEqual([]);
  });

  it('retracts when the hand opens', () => {
    const { bs, events } = drive([['fist', 0.4], ['point', 0.5], ['open', 0.6]]);
    expect(events).toEqual(['ignite', 'retract']);
    expect(bs.blades.size).toBe(0);
  });

  it('igniting (the blade growing) is not counted as a swing', () => {
    const hm = new HandManager();
    const bs = new BladeSystem();
    let t = 0, maxSpeed = 0;
    const step = (pose: Pose, secs: number) => {
      for (let k = 0; k < secs * 60; k++) {
        t += 1 / 60;
        hm.update([makeHand(pose, 400, 400, 80)], t, 1 / 60);
        bs.update(hm.hands, 1 / 60, t, 768);
        for (const s of bs.swings()) maxSpeed = Math.max(maxSpeed, s.speed);
        for (const b of bs.blades.values()) maxSpeed = Math.max(maxSpeed, b.speed);
      }
    };
    step('fist', 0.4); step('point', 0.5);
    expect(bs.blades.size).toBe(1);
    expect(maxSpeed).toBeLessThan(200);
  });

  it('measures swing speed and hits what it sweeps through', () => {
    // fist → point, then swing the hand sideways fast
    const { bs } = drive([['fist', 0.4], ['point', 0.4], ['point', 0.15]], 400, 400, (t) => (t > 0.85 ? 400 + (t - 0.85) * 3000 : 400));
    const s = bs.swings()[0];
    expect(s.speed).toBeGreaterThan(1500);
    expect(s.motion.x).toBeGreaterThan(0.9);
    // a circle the blade just passed through
    const midX = (s.prevTip.x + s.tip.x) / 2, midY = (s.base.y + s.tip.y) / 2;
    expect(sweptHitsCircle(s, { x: midX, y: midY }, 10)).toBe(true);
    expect(sweptHitsCircle(s, { x: midX + 600, y: midY }, 10)).toBe(false);
  });
});
