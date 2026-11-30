import { renderDemoRoom, type Toy } from './demoRoom';

/**
 * Frame sources: the real webcam, or a rendered desk scene for the no-camera demo and tests.
 * `el` is the raw (un-mirrored) frame; the app shows it mirrored like a selfie.
 */
export interface FrameSource {
  readonly kind: 'camera' | 'sim';
  readonly el: HTMLVideoElement | HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
  /** Increments whenever a new frame is available. */
  readonly frame: number;
  update(tSec: number): void;
}

export class CameraSource implements FrameSource {
  readonly kind = 'camera' as const;
  readonly el: HTMLVideoElement;
  frame = 0;
  private lastTime = -1;
  private constructor(el: HTMLVideoElement) { this.el = el; }
  get width() { return this.el.videoWidth || 1280; }
  get height() { return this.el.videoHeight || 720; }

  static async open(): Promise<CameraSource> {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user', frameRate: { ideal: 60 } },
      audio: false,
    });
    const v = document.createElement('video');
    v.playsInline = true; v.muted = true; v.srcObject = stream;
    await v.play();
    await new Promise<void>((res) => (v.readyState >= 2 ? res() : v.addEventListener('loadeddata', () => res(), { once: true })));
    return new CameraSource(v);
  }

  update() {
    if (this.el.currentTime !== this.lastTime) { this.lastTime = this.el.currentTime; this.frame++; }
  }
}

/** Demo "camera": a photoreal desk rendered once (mug, rubber duck, apple, plant, books). */
export class SimSource implements FrameSource {
  readonly kind = 'sim' as const;
  readonly el: HTMLCanvasElement;
  readonly width = 1280;
  readonly height = 720;
  frame = 1;
  /** Where each object sits in raw (un-mirrored) frame pixels — used by the e2e tests. */
  readonly toys: Toy[];
  constructor() {
    const r = renderDemoRoom(this.width, this.height);
    this.el = r.canvas;
    this.toys = r.toys;
  }
  update() { /* static frame */ }
}
