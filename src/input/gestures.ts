import type { V2, V3 } from '../util/math';

/**
 * Pure hand-pose classification on 21 MediaPipe landmarks.
 * Landmarks are in display pixels (x right, y down); z is MediaPipe's relative depth
 * scaled to pixels. Every threshold is relative to hand size, so it works at any distance.
 *
 * Index map: 0 wrist | thumb 1-4 | index 5-8 | middle 9-12 | ring 13-16 | pinky 17-20
 */
export type Pose = 'pinch' | 'point' | 'open' | 'fist' | 'none';

export const FINGERS = {
  thumb: [1, 2, 3, 4],
  index: [5, 6, 7, 8],
  middle: [9, 10, 11, 12],
  ring: [13, 14, 15, 16],
  pinky: [17, 18, 19, 20],
} as const;

export const BONES: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

const d = (a: V2, b: V2) => Math.hypot(a.x - b.x, a.y - b.y);

/** Wrist to middle-finger knuckle: stable reference length for the whole hand. */
export function handSize(lm: readonly V3[]): number {
  return Math.max(1e-6, d(lm[0], lm[9]));
}

/** A finger counts as extended when its tip is clearly farther from the wrist than its middle joint. */
export function fingerExtended(lm: readonly V3[], finger: 'index' | 'middle' | 'ring' | 'pinky'): boolean {
  const [, pip, , tip] = FINGERS[finger];
  return d(lm[tip], lm[0]) > d(lm[pip], lm[0]) * 1.12;
}

export function pinchRatio(lm: readonly V3[]): number {
  return d(lm[4], lm[8]) / handSize(lm);
}

export const PINCH_ON = 0.3;
export const PINCH_OFF = 0.46;

export interface PoseResult { pose: Pose; pinching: boolean; pinchRatio: number }

/** Classify with hysteresis on the pinch so it does not flicker at the threshold. */
export function classifyPose(lm: readonly V3[], wasPinching: boolean): PoseResult {
  const pr = pinchRatio(lm);
  const idx = fingerExtended(lm, 'index');
  const mid = fingerExtended(lm, 'middle');
  const ring = fingerExtended(lm, 'ring');
  const pinky = fingerExtended(lm, 'pinky');
  const pinching = wasPinching ? pr < PINCH_OFF : pr < PINCH_ON;
  // A fist also brings thumb and index close together; it is not a pinch when every finger is curled.
  const curledAll = !idx && !mid && !ring && !pinky;
  if (pinching && !(curledAll && pr > 0.18)) return { pose: 'pinch', pinching: true, pinchRatio: pr };
  if (idx && !mid && !ring && !pinky) return { pose: 'point', pinching: false, pinchRatio: pr };
  if (idx && mid && ring && pinky) return { pose: 'open', pinching: false, pinchRatio: pr };
  if (curledAll) return { pose: 'fist', pinching: false, pinchRatio: pr };
  return { pose: 'none', pinching: false, pinchRatio: pr };
}

export function pinchPoint(lm: readonly V3[]): V2 {
  return { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
}

export function palmCenter(lm: readonly V3[]): V2 {
  const ids = [0, 5, 9, 13, 17];
  let x = 0, y = 0;
  for (const i of ids) { x += lm[i].x; y += lm[i].y; }
  return { x: x / ids.length, y: y / ids.length };
}

/** Point a little beyond the index fingertip, along the finger: "what you are pointing at". */
export function pointTarget(lm: readonly V3[], reach = 0.45): V2 {
  const tip = lm[8], pip = lm[6];
  const len = Math.max(1e-6, d(tip, pip));
  const s = (handSize(lm) * reach) / len;
  return { x: tip.x + (tip.x - pip.x) * s, y: tip.y + (tip.y - pip.y) * s };
}

/** Convex hull (monotone chain) of 2D points, counter-clockwise in a y-down frame's math sense. */
export function convexHull(pts: readonly V2[]): V2[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: V2, a: V2, b: V2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: V2[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  const upper: V2[] = [];
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}
