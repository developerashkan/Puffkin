/** Walking without sliding: a planted foot moves back exactly as fast as the body moves forward. */
export interface Foot { z: number; y: number; pitch: number; stance: boolean }
export const DUTY = 0.6;

/** Foot position relative to the body (z forward, y up) at `phase` (0..1) for a stride of `D`. */
export function footAt(phase: number, D: number, lift: number): Foot {
  const p = ((phase % 1) + 1) % 1;
  if (p < DUTY) {
    const k = p / DUTY;
    // heel strike, flat, push off on the toes
    return { z: D * DUTY * (0.5 - k), y: 0, pitch: k < 0.12 ? -0.3 * (1 - k / 0.12) : k > 0.75 ? 0.55 * ((k - 0.75) / 0.25) : 0, stance: true };
  }
  const k = (p - DUTY) / (1 - DUTY), e = k * k * (3 - 2 * k);
  return { z: D * DUTY * (-0.5 + e), y: lift * Math.sin(Math.PI * k), pitch: 0.55 * (1 - k) * (1 - k) - 0.3 * k * k, stance: false };
}

/** Two-bone leg in its own plane: hip pitch and knee bend that put the ankle at (z, -h). */
export function legIK(z: number, h: number, a: number, b: number) {
  const d = Math.min(a + b - 1e-4, Math.max(Math.abs(a - b) + 1e-4, Math.hypot(z, h)));
  const knee = Math.PI - Math.acos(Math.max(-1, Math.min(1, (a * a + b * b - d * d) / (2 * a * b))));
  const hip = Math.atan2(z, h) + Math.acos(Math.max(-1, Math.min(1, (a * a + d * d - b * b) / (2 * a * d))));
  return { hip, knee };
}
