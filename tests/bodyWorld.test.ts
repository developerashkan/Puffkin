import { describe, expect, it } from 'vitest';
import { BodyWorld } from '../src/modes/bodyWorld';

const fixed = () => 0.5;

function runFor(w: BodyWorld, seconds: number) {
  for (let i = 0; i < seconds * 60; i++) w.step(1 / 60);
}

describe('body world', () => {
  it('without a bridge the critters fall into the lava', () => {
    const w = new BodyWorld();
    w.buildLevel(1, fixed); w.total = 3;
    runFor(w, 30);
    expect(w.lost).toBe(3);
    expect(w.saved).toBe(0);
    expect(w.finished).toBe(true);
  });

  it('an arm across the gap saves them', () => {
    const w = new BodyWorld();
    w.buildLevel(1, fixed); w.total = 3;
    const g = w.groundY;
    // a flat "arm" 3 cells thick at ground level spanning the gap
    w.setBody((x, y) => x > w.gap.a - 4 && x < w.gap.b + 4 && y > g && y < g + 3);
    runFor(w, 40);
    expect(w.saved).toBe(3);
    expect(w.lost).toBe(0);
  });

  it('climbs small steps but turns at tall walls', () => {
    const w = new BodyWorld();
    w.buildLevel(1, fixed); w.total = 1;
    const g = w.groundY;
    w.setBody((x, y) => x > 20 && x < 24 && y > g - 2.5 && y < g); // 2-cell step
    runFor(w, 6);
    const c = w.critters[0];
    expect(c.x).toBeGreaterThan(24);
    const w2 = new BodyWorld();
    w2.buildLevel(1, fixed); w2.total = 1;
    w2.setBody((x, y) => x > 20 && x < 24 && y > g - 10 && y < g); // 10-cell wall
    runFor(w2, 6);
    expect(w2.critters[0].x).toBeLessThan(21);
  });

  it('a rising body lifts a critter instead of trapping it', () => {
    const w = new BodyWorld();
    w.buildLevel(1, fixed); w.total = 1;
    runFor(w, 0.8);
    const c = w.critters[0];
    const x = Math.floor(c.x);
    w.setBody((cx, cy) => Math.abs(cx - x) < 6 && cy > w.groundY - 12);
    w.step(1 / 60);
    expect(c.y).toBeLessThan(w.groundY - 11);
    expect(c.state).not.toBe('dead');
  });
});
