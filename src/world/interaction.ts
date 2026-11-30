import * as THREE from 'three';
import type { Creature } from '../creature/creature';
import type { Hand } from '../input/hands';
import { clamp, dist2 } from '../util/math';
import type { Stage } from './stage';

interface TwoHand { c: Creature; d0: number; a0: number; s0: number; yaw0: number; dx0: number; dy0: number }

export interface InteractionHooks {
  onGrab(c: Creature): void;
  onThrow(c: Creature, speed: number): void;
  onPoke(c: Creature, at: THREE.Vector3): void;
  onPet(c: Creature): void;
  onPop(c: Creature): void;
}

/**
 * Hands ↔ creatures:
 * pinch = grab & carry, release = throw (hand velocity), two pinches = resize / stretch / twist,
 * pointing finger = poke, open palm hovering = pet, open palm held still = "come here".
 */
export class Interaction {
  /** slot → creature it holds */
  readonly holding = new Map<number, Creature>();
  private heldVel = new Map<number, { x: number; y: number }>();
  private two: TwoHand | null = null;
  private petT = new Map<number, number>();
  private pokeCooldown = new Map<number, number>();
  private callT = new Map<number, number>();
  enabled = true;

  constructor(private stage: Stage, private hooks: InteractionHooks) {}

  grabbingSlots() { return new Set(this.holding.keys()); }

  private pick(creatures: Creature[], p: { x: number; y: number }, slack = 1.25): Creature | null {
    let best: Creature | null = null, bd = Infinity;
    for (const c of creatures) {
      if (!c.alive || !c.rb) continue;
      const sc = c.screenCircle(this.stage);
      const d = Math.hypot(sc.x - p.x, sc.y - p.y);
      if (d < sc.r * slack && d / sc.r < bd) { bd = d / sc.r; best = c; }
    }
    return best;
  }

  update(hands: Hand[], creatures: Creature[], dt: number, t: number) {
    const present = new Set(hands.map((h) => h.slot));
    // hands that vanished drop what they hold (gently)
    for (const [slot, c] of [...this.holding]) {
      if (!present.has(slot)) { this.holding.delete(slot); c.release(slot, new THREE.Vector3(0, 0, 0)); }
    }
    for (const c of creatures) { c.callTarget = null; }
    if (!this.enabled) { this.two = null; return; }

    for (const h of hands) {
      // --- grab / release
      if (h.justPinched && !this.holding.has(h.slot)) {
        const c = this.pick(creatures, h.pinch);
        if (c) { this.holding.set(h.slot, c); c.grab(h.slot); this.hooks.onGrab(c); }
      }
      if (h.pinching && this.holding.has(h.slot)) this.heldVel.set(h.slot, { ...h.palmVel });
      if (!h.pinching && this.holding.has(h.slot)) {
        const c = this.holding.get(h.slot)!;
        this.holding.delete(h.slot);
        const upp = this.stage.unitsPerPx(c.root.position.z);
        // throw with how the hand was moving while it still held on (the fingers opening jerk the
        // landmarks; that must not turn a gentle set-down into a throw)
        const hv = this.heldVel.get(h.slot) ?? h.palmVel;
        this.heldVel.delete(h.slot);
        const v = new THREE.Vector3(hv.x * upp, -hv.y * upp, 0).multiplyScalar(1.15);
        if (v.length() > 26) v.setLength(26);
        // a fast throw also sends it a little into the scene
        v.z = -Math.min(4, v.length() * 0.15);
        c.release(h.slot, v);
        if (v.length() > 3) this.hooks.onThrow(c, v.length());
      }

      // --- poke with a pointing finger
      if (h.stablePose === 'point') {
        for (const c of creatures) {
          if (!c.alive || c.state === 'grabbed') continue;
          const sc = c.screenCircle(this.stage);
          if (dist2(sc, h.tip) < sc.r * 0.75 && (this.pokeCooldown.get(c.id) ?? 0) < t) {
            this.pokeCooldown.set(c.id, t + 0.6);
            const at = this.stage.screenToWorld(h.tip.x, h.tip.y, c.root.position.z);
            c.poke(at);
            this.hooks.onPoke(c, at);
          }
        }
      }

      // --- open palm: pet when hovering a creature, call when held still elsewhere
      if (h.stablePose === 'open') {
        const c = this.pick(creatures, h.palm, 1.0);
        if (c && c.state === 'alive') {
          const k = (this.petT.get(h.slot) ?? 0) + dt;
          this.petT.set(h.slot, k);
          if (k > 0.7) { this.petT.set(h.slot, 0); this.hooks.onPet(c); c.jiggle(0.2); }
        } else this.petT.set(h.slot, 0);
        const still = Math.hypot(h.vel.x, h.vel.y) < h.size * 1.2;
        const k = still ? (this.callT.get(h.slot) ?? 0) + dt : 0;
        this.callT.set(h.slot, k);
        if (k > 0.9) {
          const w = this.stage.screenToWorld(h.palm.x, h.palm.y, 0);
          for (const cr of creatures) if (cr.state === 'alive') cr.callTarget = new THREE.Vector3(w.x, 0, 0.8);
          if (k < 0.9 + dt * 1.5) for (const cr of creatures) if (cr.state === 'alive') cr.sayHi();
        }
      } else { this.callT.set(h.slot, 0); this.petT.set(h.slot, 0); }
    }

    // --- carrying: one hand moves, two hands scale / stretch / twist
    const bySlots = new Map<Creature, Hand[]>();
    for (const [slot, c] of this.holding) {
      const h = hands.find((x) => x.slot === slot);
      if (!h) continue;
      if (!bySlots.has(c)) bySlots.set(c, []);
      bySlots.get(c)!.push(h);
    }
    let twoActive = false;
    for (const [c, hs] of bySlots) {
      if (hs.length >= 2) {
        twoActive = true;
        const [a, b] = hs;
        const dx = b.pinch.x - a.pinch.x, dy = b.pinch.y - a.pinch.y;
        const d = Math.hypot(dx, dy), ang = Math.atan2(dy, dx);
        if (!this.two || this.two.c !== c) {
          // reference distance never smaller than the creature itself, so close pinches don't explode the scale
          const r = c.screenCircle(this.stage).r;
          this.two = { c, d0: Math.max(d, r * 1.2, 40), a0: ang, s0: c.userScale, yaw0: c.twist, dx0: Math.max(20, Math.abs(dx)), dy0: Math.max(20, Math.abs(dy)) };
        }
        const T = this.two;
        const s = clamp(T.s0 * (d / T.d0), 0.3, 3.6);
        if (s > 3.45) { this.hooks.onPop(c); this.holding.forEach((cc, slot) => { if (cc === c) this.holding.delete(slot); }); this.two = null; continue; }
        c.setScale(s);
        // stretch: how the pull direction changed (wide vs tall) squashes the body visually
        const ratio = (Math.abs(dy) + 20) / (Math.abs(dx) + 20) / ((T.dy0 + 20) / (T.dx0 + 20));
        const st = clamp(Math.pow(ratio, 0.35), 0.65, 1.5);
        c.deform.set(1 / Math.sqrt(st), Math.sqrt(st));
        const mid = { x: (a.pinch.x + b.pinch.x) / 2, y: (a.pinch.y + b.pinch.y) / 2 };
        c.grabTarget.copy(this.stage.screenToWorld(mid.x, mid.y, c.root.position.z));
        let da = ang - T.a0;
        if (da > Math.PI) da -= Math.PI * 2; else if (da < -Math.PI) da += Math.PI * 2;
        c.twist = T.yaw0 + da * 1.5;
      } else {
        const h = hs[0];
        c.grabTarget.copy(this.stage.screenToWorld(h.pinch.x, h.pinch.y, c.root.position.z));
        c.grabTarget.y = Math.max(c.grabTarget.y, 0.2);
        c.deform.lerp(new THREE.Vector2(1, 1), 0.2);
      }
    }
    if (!twoActive) this.two = null;
    for (const c of creatures) if (!bySlots.has(c)) c.deform.lerp(new THREE.Vector2(1, 1), 0.15);
  }
}
