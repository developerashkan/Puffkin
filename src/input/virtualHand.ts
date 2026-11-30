import type { V3 } from '../util/math';
import type { Pose } from './gestures';

/**
 * Synthesises 21 MediaPipe-style hand landmarks for a pose. Used by the demo/simulation
 * mode (no camera) and by tests, so the same gesture code runs on fake and real hands.
 * Canonical hand: units of wrist→middle-knuckle = 1, y up, fingers pointing up, palm to camera.
 */
type P = [number, number];
const OPEN: P[] = [
  [0, 0],
  [-0.25, 0.25], [-0.45, 0.45], [-0.6, 0.65], [-0.72, 0.82],
  [-0.3, 0.95], [-0.33, 1.35], [-0.35, 1.6], [-0.37, 1.82],
  [0, 1], [0, 1.45], [0, 1.72], [0, 1.95],
  [0.27, 0.95], [0.3, 1.35], [0.32, 1.6], [0.33, 1.8],
  [0.5, 0.85], [0.56, 1.15], [0.6, 1.35], [0.63, 1.52],
];

function curl(h: P[], mcp: number) {
  const m = h[mcp];
  h[mcp + 1] = [m[0], m[1] + 0.38];
  h[mcp + 2] = [m[0] + 0.02, m[1] + 0.22];
  h[mcp + 3] = [m[0] + 0.03, m[1] + 0.06];
}

export function canonicalHand(pose: Pose): P[] {
  const h = OPEN.map((p) => [p[0], p[1]] as P);
  switch (pose) {
    case 'open':
      break;
    case 'point':
      curl(h, 9); curl(h, 13); curl(h, 17);
      h[3] = [-0.35, 0.6]; h[4] = [-0.15, 0.7];
      break;
    case 'fist':
      curl(h, 5); curl(h, 9); curl(h, 13); curl(h, 17);
      h[3] = [-0.4, 0.62]; h[4] = [-0.1, 0.78];
      break;
    case 'pinch':
      h[6] = [-0.4, 1.3]; h[7] = [-0.48, 1.32]; h[8] = [-0.52, 1.2];
      h[3] = [-0.58, 0.88]; h[4] = [-0.54, 1.16];
      break;
    case 'none':
      curl(h, 13); curl(h, 17);
      break;
  }
  return h;
}

/**
 * @param cx,cy palm centre in display px  @param size wrist→knuckle in px  @param angle radians (0 = fingers up)
 */
export function makeHand(pose: Pose, cx: number, cy: number, size: number, angle = 0): V3[] {
  const h = canonicalHand(pose);
  const c = Math.cos(angle), s = Math.sin(angle);
  // palm centre of the canonical hand is roughly (0, 0.55)
  return h.map(([x, y]) => {
    const px = x, py = y - 0.55;
    const rx = px * c - py * s, ry = px * s + py * c;
    return { x: cx + rx * size, y: cy - ry * size, z: 0 };
  });
}
