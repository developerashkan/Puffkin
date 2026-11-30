import type { Creature } from '../creature/creature';
import type { BuildResult } from '../creature/factory';
import type { Hand } from '../input/hands';
import { dist2, type V2 } from '../util/math';

export type PuffSub = 'object' | 'draw';
export type PuffPhase = 'idle' | 'aim' | 'cutting' | 'sticker' | 'drawing';

export interface PuffHost {
  /** Cut the object under a display point; async so the UI can paint "snipping" first. */
  cutAt(p: V2): Promise<BuildResult>;
  strokeToSpec(stroke: V2[]): BuildResult;
  spawnSticker(r: BuildResult & { ok: true }): Creature;
  awaken(c: Creature): void;
  discard(c: Creature): void;
  fail(reason: string): void;
  isOverCreature(p: V2): boolean;
  inflateSound(level: number, blowing: number): void;
  stopInflateSound(): void;
}

const DWELL = 0.85;
// One or two short puffs are enough: nobody should run out of breath to make a creature.
const INFLATE_RATE = 1.5;   // per second at a moderate blow (strength ≥ 0.55 counts as full)
const PUFF_KICK = 0.22;     // every new puff (blow onset) gives an instant boost

/**
 * Creation flow. Object: point (or click) → cut out → sticker → blow → alive.
 * Draw: point and trace a loop in the air (or drag) → sticker → blow → alive.
 */
export class PuffMode {
  sub: PuffSub = 'object';
  phase: PuffPhase = 'idle';
  pending: Creature | null = null;
  aim: V2 | null = null;
  dwell = 0;
  stroke: V2[] = [];
  private notPointT = 0;
  private cooldown = 0;
  private fistT = 0;
  private wasBlowing = false;

  constructor(private host: PuffHost) {}

  setSub(s: PuffSub) {
    this.sub = s;
    this.stroke = [];
    if (this.phase === 'aim' || this.phase === 'drawing') this.phase = 'idle';
  }

  cancel() {
    if (this.pending) { this.host.discard(this.pending); this.pending = null; }
    this.host.stopInflateSound();
    this.phase = 'idle'; this.stroke = []; this.dwell = 0;
  }

  /** Click / tap fallback. */
  async clickAt(p: V2) {
    if (this.sub !== 'object' || this.phase !== 'idle' || this.pending) return;
    await this.cut(p);
  }

  private async cut(p: V2) {
    this.phase = 'cutting';
    this.aim = p;
    const r = await this.host.cutAt(p);
    this.dwell = 0;
    this.cooldown = 1.0;
    if (!r.ok) { this.phase = 'idle'; this.host.fail(r.reason); return; }
    this.pending = this.host.spawnSticker(r);
    this.phase = 'sticker';
  }

  private finishStroke() {
    const s = this.stroke;
    this.stroke = [];
    this.phase = 'idle';
    const r = this.host.strokeToSpec(s);
    if (!r.ok) { if (s.length > 12) this.host.fail(r.reason); return; }
    this.pending = this.host.spawnSticker(r);
    this.phase = 'sticker';
  }

  /** Pointer (mouse / touch) drawing. */
  pointerStroke(kind: 'down' | 'move' | 'up', p: V2) {
    if (this.sub !== 'draw' || this.pending) return;
    if (kind === 'down') { this.stroke = [p]; this.phase = 'drawing'; }
    else if (kind === 'move' && this.phase === 'drawing') { if (dist2(p, this.stroke[this.stroke.length - 1]) > 4) this.stroke.push(p); }
    else if (kind === 'up' && this.phase === 'drawing') this.finishStroke();
  }

  update(dt: number, hands: Hand[], blow: number) {
    this.cooldown = Math.max(0, this.cooldown - dt);

    if (this.pending) {
      const c = this.pending;
      // fist held = cancel
      if (hands.some((h) => h.stablePose === 'fist')) this.fistT += dt; else this.fistT = 0;
      if (this.fistT > 1.0) { this.fistT = 0; this.cancel(); return; }
      const blowing = blow > 0.06;
      if (blowing && !this.wasBlowing) c.inflate = Math.min(1, c.inflate + PUFF_KICK);
      if (blowing) c.inflate = Math.min(1, c.inflate + Math.min(1, blow / 0.55) * INFLATE_RATE * dt);
      this.wasBlowing = blowing;
      if (blowing) c.jiggle(blow * dt * 2);
      this.host.inflateSound(c.inflate, blow);
      if (c.inflate >= 1) {
        this.host.stopInflateSound();
        this.pending = null;
        this.phase = 'idle';
        this.host.awaken(c);
      }
      return;
    }
    if (this.phase === 'cutting') return;

    const pointers = hands.filter((h) => h.stablePose === 'point');
    if (this.sub === 'object') {
      if (!pointers.length || this.cooldown > 0) { this.phase = 'idle'; this.dwell = 0; this.aim = null; return; }
      // two pointing hands frame the object between them
      const target = pointers.length >= 2
        ? { x: (pointers[0].tip.x + pointers[1].tip.x) / 2, y: (pointers[0].tip.y + pointers[1].tip.y) / 2 }
        : pointers[0].aim;
      if (this.host.isOverCreature(target)) { this.phase = 'idle'; this.dwell = 0; this.aim = target; return; }
      const tol = pointers[0].size * 0.35;
      if (this.aim && dist2(this.aim, target) < tol) {
        this.dwell += dt;
        this.aim = { x: this.aim.x * 0.85 + target.x * 0.15, y: this.aim.y * 0.85 + target.y * 0.15 };
      } else { this.aim = target; this.dwell = 0; }
      this.phase = 'aim';
      if (this.dwell >= DWELL) void this.cut(this.aim);
      return;
    }

    // draw
    const h = pointers[0];
    if (this.phase === 'drawing') {
      if (h) {
        this.notPointT = 0;
        const last = this.stroke[this.stroke.length - 1];
        if (!last || dist2(last, h.tip) > 5) this.stroke.push({ ...h.tip });
        // closed the loop?
        let len = 0;
        for (let i = 1; i < this.stroke.length; i++) len += dist2(this.stroke[i], this.stroke[i - 1]);
        if (len > 350 && dist2(this.stroke[0], h.tip) < Math.max(30, h.size * 0.45)) this.finishStroke();
      } else {
        this.notPointT += dt;
        if (this.notPointT > 0.3) this.finishStroke();
      }
    } else if (h && h.poseAge > 0.15) {
      this.phase = 'drawing';
      this.stroke = [{ ...h.tip }];
      this.notPointT = 0;
    } else this.phase = 'idle';
  }

  /** 0..1 progress of the dwell ring. */
  get dwellProgress() { return Math.min(1, this.dwell / DWELL); }
}
