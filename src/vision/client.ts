import type { BuildPayload, RawToWorld } from './buildCore';
import type { V2 } from '../util/math';

export interface Box { x: number; y: number; w: number; h: number }

/**
 * Main-thread handle to the vision worker. Nothing here blocks: hand / person / face requests
 * are fire-and-forget (one in flight each, newest frame wins) and object builds return promises.
 */
export class VisionClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: unknown) => void }>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  private busy = { hands: false, person: false, face: false };
  ready = false;
  delegates: Record<string, string> = {};
  depthStatus = 'off';
  lastError = '';

  /** Latest results */
  hands: number[][][] = [];
  handsSeq = 0;
  personMask: { w: number; h: number; data: Float32Array } | null = null;
  face: Box | null = null;

  constructor() {
    this.worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const m = e.data;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) { this.lastError = m.error; p.reject(new Error(m.error)); } else p.resolve(m);
    };
    this.worker.onerror = (e) => { this.lastError = String(e.message ?? e); };
  }

  private call<T = any>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  async init(want: { hands: boolean; person: boolean; face: boolean; mesh?: boolean }) {
    const base = new URL(import.meta.env.BASE_URL, location.href).href;
    const r = await this.call({ type: 'init', base, want });
    this.delegates = r.delegates; this.ready = true;
    return r;
  }

  /** Load and run the depth model once (in the background) so the first creature doesn't wait for it. */
  warmDepth() { return this.call({ type: 'depth-warm' }).then((r) => { this.depthStatus = r.depth; }); }

  /** Load more models later (e.g. person/face when body mode opens). */
  want(want: { hands: boolean; person: boolean; face: boolean; mesh?: boolean }) { return this.call({ type: 'want', want }).then((r) => { this.delegates = r.delegates; }); }

  private async bitmap(src: CanvasImageSource, resize?: { w: number; h: number }) {
    return resize
      ? createImageBitmap(src as ImageBitmapSource, { resizeWidth: resize.w, resizeHeight: resize.h, resizeQuality: 'medium' })
      : createImageBitmap(src as ImageBitmapSource);
  }

  /** Non-blocking: sends the frame if the previous hand request is done. */
  pumpHands(src: CanvasImageSource) {
    if (this.busy.hands) return;
    this.busy.hands = true;
    void this.bitmap(src).then((bm) => this.call({ type: 'hands', bitmap: bm, ts: performance.now() }, [bm]))
      .then((r) => { this.hands = r.landmarks; this.handsSeq++; })
      .catch(() => {}).finally(() => { this.busy.hands = false; });
  }

  pumpPerson(src: CanvasImageSource, w = 256, h = 144) {
    if (this.busy.person) return;
    this.busy.person = true;
    void this.bitmap(src, { w, h }).then((bm) => this.call({ type: 'person', bitmap: bm, ts: performance.now() }, [bm]))
      .then((r) => { if (r.mask) this.personMask = r.mask; })
      .catch(() => {}).finally(() => { this.busy.person = false; });
  }

  pumpFace(src: CanvasImageSource) {
    if (this.busy.face) return;
    this.busy.face = true;
    void this.bitmap(src, { w: 480, h: 270 }).then((bm) => this.call({ type: 'face', bitmap: bm, ts: performance.now() }, [bm]))
      .then((r) => { this.face = r.box; })
      .catch(() => {}).finally(() => { this.busy.face = false; });
  }

  private meshBusy = false;
  /** Face surface of a frame (null while one is in flight). Landmarks are normalised to the bitmap. */
  async mesh(bm: ImageBitmap, scan: boolean): Promise<{ lm: number[] | null; mask: { w: number; h: number; data: Float32Array } | null } | null> {
    if (this.meshBusy) { bm.close(); return null; }
    this.meshBusy = true;
    try { return await this.call({ type: 'mesh', bitmap: bm, scan }, [bm]); } catch { return null; } finally { this.meshBusy = false; }
  }

  async build(src: CanvasImageSource, seed: V2, hands: { lm: V2[]; pointing: boolean }[], map: RawToWorld, holeScale: number, useDepth: boolean): Promise<BuildPayload> {
    const bm = await this.bitmap(src);
    const r = await this.call<{ payload: BuildPayload; depth: string }>({ type: 'build', bitmap: bm, seed, hands, map, holeScale, useDepth }, [bm]);
    this.depthStatus = r.depth;
    return r.payload;
  }
}
