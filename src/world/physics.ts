import RAPIER from '@dimforge/rapier3d-compat';
import { BONES } from '../input/gestures';
import type { Hand } from '../input/hands';
import type { Stage } from './stage';

export { RAPIER };

/**
 * Rapier world: floor, side walls at the screen edges, front/back limits, and
 * your hands as kinematic slabs (an open palm or fist is solid: creatures stand on it,
 * get scooped and punched; a pointing finger is a solid poker).
 */
export class Physics {
  world!: RAPIER.World;
  private bounds: RAPIER.Collider[] = [];
  private acc = 0;
  readonly dt = 1 / 60;
  private handBodies: { body: RAPIER.RigidBody; col: RAPIER.Collider }[][] = [];

  static async create(): Promise<Physics> {
    await RAPIER.init();
    const p = new Physics();
    // heavier than before: objects drop and land with real weight instead of floating
    p.world = new RAPIER.World({ x: 0, y: -32, z: 0 });
    p.world.timestep = p.dt;
    return p;
  }

  buildBounds(stage: Stage) {
    for (const c of this.bounds) this.world.removeCollider(c, false);
    this.bounds = [];
    const W = stage.halfW, D = stage.halfDepth, F = stage.floorY;
    const add = (hx: number, hy: number, hz: number, x: number, y: number, z: number, friction = 0.9) => {
      const c = this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(friction).setRestitution(0.25));
      this.bounds.push(c);
    };
    add(40, 1, 20, 0, F - 1, 0);        // floor (calibrated to where real objects stood)
    add(1, 40, 20, -W - 1, 20, 0, 0.1); // left wall
    add(1, 40, 20, W + 1, 20, 0, 0.1);  // right wall
    add(40, 40, 1, 0, 20, -D - 1, 0.1); // back
    add(40, 40, 1, 0, 20, D + 1, 0.1);  // front
    add(40, 1, 20, 0, 40, 0);           // ceiling (high: throws come back down)
  }

  /** Hands → kinematic bone slabs spanning the whole stage depth. */
  /**
   * @param overlapsCreature a hand drawn over a creature is in front of it (closer to the camera),
   *   not touching it — so it must not shove it away while you reach in to grab
   */
  updateHands(hands: Hand[], stage: Stage, grabbingSlots: Set<number>, overlapsCreature: (h: Hand) => boolean = () => false) {
    while (this.handBodies.length < 2) {
      this.handBodies.push(BONES.map(() => {
        const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -50, 0));
        const col = this.world.createCollider(RAPIER.ColliderDesc.cuboid(0.1, 0.05, stage.halfDepth + 0.5).setFriction(1.2).setEnabled(false), body);
        return { body, col };
      }));
    }
    for (let s = 0; s < 2; s++) {
      const hand = hands.find((h) => h.slot === s);
      const parts = this.handBodies[s];
      const pose = hand?.stablePose;
      const solid = !!hand && hand.lost === 0 && hand.age > 0.25 && !grabbingSlots.has(s)
        && (pose === 'open' || pose === 'fist' || pose === 'point') && hand.poseAge > 0.12 && !overlapsCreature(hand);
      BONES.forEach(([a, b], i) => {
        const { body, col } = parts[i];
        const onlyIndex = pose === 'point';
        const isIndex = (a >= 5 && a <= 8) && (b >= 5 && b <= 8);
        const enabled = solid && (!onlyIndex || isIndex);
        if (col.isEnabled() !== enabled) col.setEnabled(enabled);
        if (!hand) { body.setNextKinematicTranslation({ x: 0, y: -50, z: 0 }); return; }
        const pa = stage.screenToWorld(hand.lm[a].x, hand.lm[a].y, 0);
        const pb = stage.screenToWorld(hand.lm[b].x, hand.lm[b].y, 0);
        const len = Math.max(0.02, Math.hypot(pb.x - pa.x, pb.y - pa.y));
        const ang = Math.atan2(pb.y - pa.y, pb.x - pa.x);
        const thick = Math.max(0.05, hand.size * stage.unitsPerPx() * 0.11);
        col.setHalfExtents({ x: len / 2 + thick * 0.5, y: thick, z: stage.halfDepth + 0.5 });
        body.setNextKinematicTranslation({ x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2, z: 0 });
        body.setNextKinematicRotation({ x: 0, y: 0, z: Math.sin(ang / 2), w: Math.cos(ang / 2) });
      });
    }
  }

  step(dt: number, onStep: () => void) {
    this.acc += Math.min(dt, 0.1);
    let n = 0;
    while (this.acc >= this.dt && n < 4) { onStep(); this.world.step(); this.acc -= this.dt; n++; }
    if (n === 4) this.acc = 0;
  }
}
