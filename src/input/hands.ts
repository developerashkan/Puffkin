import type { V2, V3 } from '../util/math';
import { OneEuro } from '../util/oneEuro';
import type { Viewport } from '../world/viewport';
import { classifyPose, handSize, palmCenter, pinchPoint, pointTarget, type Pose } from './gestures';

/** One tracked hand in display pixels, with pose, edges and velocity. */
export interface Hand {
  slot: number;
  lm: V3[];
  pose: Pose;
  /** Pose held long enough to trust (debounced). */
  stablePose: Pose;
  poseAge: number;
  pinching: boolean;
  justPinched: boolean;
  justReleased: boolean;
  pinch: V2;
  tip: V2;
  aim: V2;
  palm: V2;
  size: number;
  /** Pinch-point velocity in px/s (smoothed). */
  vel: V2;
  /** Palm velocity in px/s: the hand's real motion (finger poses changing don't move it). */
  palmVel: V2;
  age: number;
  lost: number;
}

const POSE_DEBOUNCE = 0.09;

class Slot {
  filters = Array.from({ length: 63 }, () => new OneEuro(1.6, 0.02));
  hand: Hand | null = null;
  candidatePose: Pose = 'none';
  candidateT = 0;
  history: { t: number; p: V2; palm: V2 }[] = [];
  reset() { this.filters.forEach((f) => f.reset()); this.hand = null; this.history = []; }
}

export class HandManager {
  readonly slots = [new Slot(), new Slot()];
  hands: Hand[] = [];

  /** Feed raw MediaPipe landmarks (normalised, un-mirrored). */
  updateFromMediaPipe(results: { x: number; y: number; z: number }[][], vp: Viewport, t: number, dt: number) {
    const sets = results.map((lms) => lms.map((l) => {
      const p = vp.toDisplay(l.x, l.y);
      return { x: p.x, y: p.y, z: l.z * vp.vw * vp.scale };
    }));
    this.update(sets, t, dt);
  }

  /** Feed landmark sets already in display pixels (simulation / tests). */
  update(sets: V3[][], t: number, dt: number) {
    // assign each detection to the nearest previous slot by palm position
    const assigned: (V3[] | null)[] = [null, null];
    const used = new Set<number>();
    const pal = sets.map((s) => palmCenter(s));
    for (let si = 0; si < this.slots.length; si++) {
      const prev = this.slots[si].hand;
      if (!prev) continue;
      let best = -1, bd = Infinity;
      pal.forEach((p, i) => { if (used.has(i)) return; const d = Math.hypot(p.x - prev.palm.x, p.y - prev.palm.y); if (d < bd) { bd = d; best = i; } });
      if (best >= 0 && bd < prev.size * 4) { assigned[si] = sets[best]; used.add(best); }
    }
    sets.forEach((s, i) => {
      if (used.has(i)) return;
      const free = assigned.findIndex((a, si) => a === null && !this.slots[si].hand);
      const any = free >= 0 ? free : assigned.findIndex((a) => a === null);
      if (any >= 0) { assigned[any] = s; used.add(i); }
    });

    this.hands = [];
    this.slots.forEach((slot, si) => {
      const raw = assigned[si];
      if (!raw) {
        if (slot.hand) {
          slot.hand.lost += dt;
          // brief dropouts keep the hand (and a held creature) alive
          if (slot.hand.lost > 0.25) { slot.reset(); }
          else { slot.hand.justPinched = false; slot.hand.justReleased = false; this.hands.push(slot.hand); }
        }
        return;
      }
      const lm = raw.map((p, i) => ({
        x: slot.filters[i * 3].filter(p.x, t),
        y: slot.filters[i * 3 + 1].filter(p.y, t),
        z: slot.filters[i * 3 + 2].filter(p.z, t),
      }));
      const prev = slot.hand;
      const res = classifyPose(lm, prev?.pinching ?? false);
      if (res.pose !== slot.candidatePose) { slot.candidatePose = res.pose; slot.candidateT = 0; }
      else slot.candidateT += dt;
      const stablePose = slot.candidateT >= POSE_DEBOUNCE || !prev ? res.pose : prev.stablePose;
      const pinch = pinchPoint(lm);
      const palm = palmCenter(lm);
      slot.history.push({ t, p: pinch, palm });
      while (slot.history.length > 2 && t - slot.history[0].t > 0.12) slot.history.shift();
      const h0 = slot.history[0];
      const vel = t - h0.t > 1e-3 ? { x: (pinch.x - h0.p.x) / (t - h0.t), y: (pinch.y - h0.p.y) / (t - h0.t) } : { x: 0, y: 0 };
      const palmVel = t - h0.t > 1e-3 ? { x: (palm.x - h0.palm.x) / (t - h0.t), y: (palm.y - h0.palm.y) / (t - h0.t) } : { x: 0, y: 0 };
      const pinching = res.pinching;
      const hand: Hand = {
        slot: si, lm, pose: res.pose, stablePose,
        poseAge: prev && prev.stablePose === stablePose ? prev.poseAge + dt : 0,
        pinching,
        justPinched: pinching && !(prev?.pinching ?? false),
        justReleased: !pinching && (prev?.pinching ?? false),
        pinch, tip: { x: lm[8].x, y: lm[8].y }, aim: pointTarget(lm), palm,
        size: handSize(lm), vel, palmVel, age: (prev?.age ?? 0) + dt, lost: 0,
      };
      slot.hand = hand;
      this.hands.push(hand);
    });
  }
}
