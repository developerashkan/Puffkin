import type { Hand } from '../input/hands';
import { clamp, type V2 } from '../util/math';

/**
 * Light blade: make a fist, then flick your index finger out → a glowing blade ignites from the
 * fingertip. Open the hand to put it away. Pure gesture/geometry logic + 2D rendering; the app
 * decides what a swing hits.
 */
export interface Swing {
  slot: number;
  base: V2; tip: V2; prevBase: V2; prevTip: V2;
  /** Tip speed in px/s. */
  speed: number;
  /** Unit direction of the tip's motion (screen). */
  motion: V2;
  color: string;
  /** Seconds fully extended. */
  armedFor: number;
}

interface SlotState { pose: string; fistT: number; fistEndedAt: number }

export class Blade {
  ext = 0;
  on = true;
  base: V2 = { x: 0, y: 0 };
  tip: V2 = { x: 0, y: 0 };
  prevBase: V2 = { x: 0, y: 0 };
  prevTip: V2 = { x: 0, y: 0 };
  fullTip: V2 = { x: 0, y: 0 };
  prevFullTip: V2 = { x: 0, y: 0 };
  speed = 0;
  motion: V2 = { x: 0, y: 0 };
  trail: { base: V2; tip: V2; age: number }[] = [];
  lostT = 0;
  /** Seconds the blade has been fully out (no cutting right at ignition). */
  onT = 0;
  constructor(readonly slot: number, readonly color: string, readonly core: string) {}
}

export const BLADE_COLORS = [
  { color: '#38c8ff', core: '#effbff' },
  { color: '#ff4d8b', core: '#fff0f6' },
];

export class BladeSystem {
  readonly blades = new Map<number, Blade>();
  private st = new Map<number, SlotState>();
  /** Callbacks for sounds. */
  onIgnite: (b: Blade) => void = () => {};
  onRetract: (b: Blade) => void = () => {};

  isArmed(slot: number) { const b = this.blades.get(slot); return !!b && b.on; }

  update(hands: Hand[], dt: number, now: number, screenH: number) {
    // a hand that left the view starts fresh (an old fist must not ignite on its next point)
    for (const slot of [...this.st.keys()]) if (!hands.some((h) => h.slot === slot)) this.st.delete(slot);
    for (const h of hands) {
      if (h.slot > 1) continue;
      const s = this.st.get(h.slot) ?? { pose: 'none', fistT: 0, fistEndedAt: -9 };
      const pose = h.stablePose;
      if (pose === 'fist') s.fistT += dt;
      if (s.pose === 'fist' && pose !== 'fist') { if (s.fistT >= 0.15) s.fistEndedAt = now; s.fistT = 0; }
      if (pose !== 'fist' && s.pose !== 'fist') s.fistT = 0;
      // ignite: fist → index pops out
      if (pose === 'point' && now - s.fistEndedAt < 0.7 && !this.isArmed(h.slot)) {
        const c = BLADE_COLORS[h.slot % BLADE_COLORS.length];
        const b = new Blade(h.slot, c.color, c.core);
        this.place(b, h, screenH, true);
        this.blades.set(h.slot, b);
        s.fistEndedAt = -9;
        this.onIgnite(b);
      }
      // retract: open hand
      const b = this.blades.get(h.slot);
      if (b && b.on && pose === 'open') { b.on = false; this.onRetract(b); }
      s.pose = pose;
      this.st.set(h.slot, s);
    }
    for (const [slot, b] of this.blades) {
      const h = hands.find((x) => x.slot === slot);
      if (!h) { b.lostT += dt; if (b.lostT > 0.6 && b.on) { b.on = false; this.onRetract(b); } }
      else { b.lostT = 0; this.place(b, h, screenH, false); }
      b.ext = clamp(b.ext + (b.on ? dt / 0.16 : -dt / 0.22), 0, 1);
      b.onT = b.on && b.ext >= 1 ? b.onT + dt : 0;
      b.trail.forEach((s) => (s.age += dt));
      b.trail = b.trail.filter((s) => s.age < 0.09);
      if (!b.on && b.ext <= 0) this.blades.delete(slot);
    }
    // update speed / trail after placement
    for (const b of this.blades.values()) {
      const mx = b.fullTip.x - b.prevFullTip.x, my = b.fullTip.y - b.prevFullTip.y;
      const d = Math.hypot(mx, my);
      const sp = d / Math.max(dt, 1e-3);
      b.speed = b.speed * 0.4 + sp * 0.6;
      if (d > 0.5) b.motion = { x: mx / d, y: my / d };
      b.trail.push({ base: { ...b.prevBase }, tip: { ...b.prevTip }, age: 0 });
    }
  }

  private place(b: Blade, h: Hand, screenH: number, first: boolean) {
    const tip = h.lm[8], mcp = h.lm[5];
    let dx = tip.x - mcp.x, dy = tip.y - mcp.y;
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    const full = clamp(h.size * 3.6, 140, screenH * 0.62);
    const len = full * b.ext;
    if (!first) { b.prevBase = { ...b.base }; b.prevTip = { ...b.tip }; b.prevFullTip = { ...b.fullTip }; }
    b.base = { x: tip.x, y: tip.y };
    b.tip = { x: tip.x + dx * len, y: tip.y + dy * len };
    // swing speed is measured on the full-length blade, so igniting (growing) is not a "swing"
    b.fullTip = { x: tip.x + dx * full, y: tip.y + dy * full };
    if (first) { b.prevBase = { ...b.base }; b.prevTip = { ...b.tip }; b.prevFullTip = { ...b.fullTip }; }
  }

  swings(): Swing[] {
    const out: Swing[] = [];
    for (const b of this.blades.values()) {
      if (b.ext < 0.98) continue;
      out.push({ slot: b.slot, base: b.base, tip: b.tip, prevBase: b.prevBase, prevTip: b.prevTip, speed: b.speed, motion: b.motion, color: b.color, armedFor: b.onT });
    }
    return out;
  }

  draw(g: CanvasRenderingContext2D, t: number) {
    for (const b of this.blades.values()) {
      if (b.ext <= 0) continue;
      g.save();
      g.globalCompositeOperation = 'lighter';
      // motion smear
      for (const s of b.trail) {
        const a = (1 - s.age / 0.09) * 0.22 * clamp(b.speed / 1500, 0, 1);
        if (a <= 0.01) continue;
        g.fillStyle = hexA(b.color, a);
        g.beginPath();
        g.moveTo(s.base.x, s.base.y); g.lineTo(s.tip.x, s.tip.y); g.lineTo(b.tip.x, b.tip.y); g.lineTo(b.base.x, b.base.y);
        g.closePath(); g.fill();
      }
      const flick = 0.92 + Math.sin(t * 60) * 0.04 + Math.sin(t * 23) * 0.04;
      const w = Math.max(6, Math.hypot(b.tip.x - b.base.x, b.tip.y - b.base.y) * 0.035) * flick;
      g.lineCap = 'round';
      const stroke = (width: number, style: string, blur: number) => {
        g.shadowColor = b.color; g.shadowBlur = blur;
        g.strokeStyle = style; g.lineWidth = width;
        g.beginPath(); g.moveTo(b.base.x, b.base.y); g.lineTo(b.tip.x, b.tip.y); g.stroke();
      };
      stroke(w * 4.2, hexA(b.color, 0.12), 40);
      stroke(w * 2.2, hexA(b.color, 0.45), 26);
      stroke(w * 1.2, hexA(b.color, 0.9), 14);
      g.globalCompositeOperation = 'source-over';
      stroke(w * 0.7, b.core, 6);
      // emitter glow at the fingertip
      g.globalCompositeOperation = 'lighter';
      const rg = g.createRadialGradient(b.base.x, b.base.y, 0, b.base.x, b.base.y, w * 5);
      rg.addColorStop(0, hexA(b.color, 0.6)); rg.addColorStop(1, hexA(b.color, 0));
      g.fillStyle = rg; g.beginPath(); g.arc(b.base.x, b.base.y, w * 5, 0, Math.PI * 2); g.fill();
      g.restore();
    }
  }
}

function hexA(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Does a swept blade (quad between previous and current segment) touch a circle? */
export function sweptHitsCircle(s: Swing, c: V2, r: number): boolean {
  const quad = [s.prevBase, s.prevTip, s.tip, s.base];
  // centre inside the swept quad
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const a = quad[i], b = quad[j];
    if ((a.y > c.y) !== (b.y > c.y) && c.x < ((b.x - a.x) * (c.y - a.y)) / (b.y - a.y || 1e-9) + a.x) inside = !inside;
  }
  if (inside) return true;
  for (let i = 0; i < 4; i++) {
    const a = quad[i], b = quad[(i + 1) % 4];
    const vx = b.x - a.x, vy = b.y - a.y;
    const l2 = vx * vx + vy * vy || 1e-9;
    const tt = clamp(((c.x - a.x) * vx + (c.y - a.y) * vy) / l2, 0, 1);
    if (Math.hypot(a.x + vx * tt - c.x, a.y + vy * tt - c.y) < r) return true;
  }
  return false;
}
