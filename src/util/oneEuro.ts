/**
 * One Euro filter (Casiez et al. 2012): low jitter when still, low lag when moving.
 * Standard choice for smoothing hand landmarks.
 */
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private lastT = 0;
  constructor(public minCutoff = 1.4, public beta = 0.015, public dCutoff = 1.0) {}

  private alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  reset() { this.x = null; this.dx = 0; }

  filter(value: number, tSec: number): number {
    if (this.x === null) { this.x = value; this.lastT = tSec; return value; }
    const dt = Math.max(1e-3, tSec - this.lastT);
    this.lastT = tSec;
    const rawDx = (value - this.x) / dt;
    this.dx += this.alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += this.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }
}
