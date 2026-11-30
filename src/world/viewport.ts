import type { V2 } from '../util/math';

/**
 * Maps between the raw camera frame (normalised, un-mirrored) and display pixels
 * (mirrored, object-fit: cover). Everything interactive works in display pixels.
 */
export class Viewport {
  sw = 1; sh = 1; vw = 1280; vh = 720;
  scale = 1; ox = 0; oy = 0;

  set(screenW: number, screenH: number, videoW: number, videoH: number) {
    this.sw = screenW; this.sh = screenH; this.vw = videoW; this.vh = videoH;
    this.scale = Math.max(screenW / videoW, screenH / videoH);
    this.ox = (screenW - videoW * this.scale) / 2;
    this.oy = (screenH - videoH * this.scale) / 2;
  }

  /** Raw normalised (0..1) → display px (mirrored). */
  toDisplay(nx: number, ny: number): V2 {
    return { x: (1 - nx) * this.vw * this.scale + this.ox, y: ny * this.vh * this.scale + this.oy };
  }

  /** Display px → raw normalised (0..1). */
  toRaw(px: number, py: number): V2 {
    return { x: 1 - (px - this.ox) / (this.vw * this.scale), y: (py - this.oy) / (this.vh * this.scale) };
  }

  /** Pixel size of one raw-frame pixel on screen. */
  get pxPerRaw() { return this.scale; }
}
