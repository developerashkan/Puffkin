import type { V3 } from '../util/math';
import type { Pose } from './gestures';
import { canonicalHand, makeHand } from './virtualHand';

/** x, y = palm centre; or, with `cursor`, the point that matters for the pose (pinch point / fingertip). */
export interface SimHand { x: number; y: number; pose: Pose; size: number; angle: number; cursor?: boolean }

/**
 * Virtual hands for the no-camera demo and automated tests. The mouse drives hand 0
 * (hold left button = pinch, P/O/F keys = point/open/fist); with Shift held the mouse
 * drives hand 1 instead, so two-hand gestures can be tried too. Tests call `set()` directly.
 */
export class SimHands {
  hands: (SimHand | null)[] = [null, null];
  scripted = false;
  private keyPose: Pose = 'open';
  private down = false;
  private active = 0;

  attach(target: HTMLElement) {
    target.addEventListener('pointermove', (e) => {
      if (this.scripted) return;
      this.active = e.shiftKey ? 1 : 0;
      const h = this.hands[this.active] ?? { x: e.clientX, y: e.clientY, pose: 'open' as Pose, size: 70, angle: 0, cursor: true };
      // the hand leans into fast sideways moves, so a swung blade sweeps like a real one
      const lean = Math.max(-1.1, Math.min(1.1, -(e.clientX - h.x) * 0.035));
      h.angle = h.angle * 0.6 + lean * 0.4;
      h.x = e.clientX; h.y = e.clientY;
      h.pose = this.down ? 'pinch' : this.keyPose;
      this.hands[this.active] = h;
    });
    target.addEventListener('pointerdown', (e) => { if (!this.scripted && e.button === 0) { this.down = true; this.refresh(); } });
    window.addEventListener('pointerup', () => { if (!this.scripted) { this.down = false; this.refresh(); } });
    target.addEventListener('pointerleave', () => { if (!this.scripted) this.hands[this.active] = null; });
    window.addEventListener('keydown', (e) => {
      if (this.scripted) return;
      const k = e.key.toLowerCase();
      if (k === 'p') this.keyPose = 'point'; else if (k === 'o') this.keyPose = 'open'; else if (k === 'f') this.keyPose = 'fist'; else return;
      this.refresh();
    });
  }

  private refresh() {
    const h = this.hands[this.active];
    if (h) h.pose = this.down ? 'pinch' : this.keyPose;
  }

  set(i: number, h: SimHand | null) { this.scripted = true; this.hands[i] = h; }
  release() { this.scripted = false; this.hands = [null, null]; }

  landmarks(): V3[][] {
    return this.hands.filter((h): h is SimHand => !!h).map((h) => {
      if (!h.cursor) return makeHand(h.pose, h.x, h.y, h.size, h.angle);
      // shift the palm so the pose's "business end" lands on the cursor
      const c = canonicalHand(h.pose);
      const k = h.pose === 'pinch' ? [(c[4][0] + c[8][0]) / 2, (c[4][1] + c[8][1]) / 2] : h.pose === 'point' ? c[8] : [0, 0.55];
      const px = k[0], py = k[1] - 0.55, cs = Math.cos(h.angle), sn = Math.sin(h.angle);
      const rx = px * cs - py * sn, ry = px * sn + py * cs;
      return makeHand(h.pose, h.x - rx * h.size, h.y + ry * h.size, h.size, h.angle);
    });
  }
}
