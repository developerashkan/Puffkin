/**
 * Monocular depth (Depth Anything V2 Small, Apache-2.0) around a cut-out object, used as relief so
 * the creature's 3D body follows the real object's form (a beak sticks out, a mug curves away).
 * Runs inside the vision worker on WASM (CPU), so it never competes with rendering for the GPU.
 * All files are local (public/models, public/ort).
 */
import type { V2 } from '../util/math';

type Mask = { w: number; h: number; data: Float32Array };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const MODEL = 'depth-anything-v2-small';

export class Depth {
  status: 'off' | 'loading' | 'webgpu' | 'wasm' | 'failed' = 'off';
  error = '';
  private T: Any = null;
  private model: Any = null;
  private processor: Any = null;
  private loading: Promise<void> | null = null;

  load(base: string) {
    this.loading ??= (async () => {
      this.status = 'loading';
      const T = (this.T = await import('@huggingface/transformers'));
      T.env.allowRemoteModels = false;
      T.env.allowLocalModels = true;
      // a root-relative path: transformers.js only checks local files for non-http paths
      T.env.localModelPath = `${new URL(base).pathname}models/`;
      T.env.useBrowserCache = false;
      const wasm = (T.env.backends.onnx as Any).wasm;
      if (wasm) { wasm.wasmPaths = `${base}ort/`; wasm.proxy = false; }
      this.processor = await T.AutoProcessor.from_pretrained(MODEL);
      const ip = this.processor.image_processor ?? this.processor;
      if (ip?.size) ip.size = { height: 308, width: 308 }; // plenty for an object's relief, much faster
      try {
        this.model = await T.AutoModelForDepthEstimation.from_pretrained(MODEL, { device: 'wasm', dtype: 'q8' });
        this.status = 'wasm';
      } catch (e) {
        if (!(self as Any).navigator?.gpu) throw e;
        this.model = await T.AutoModelForDepthEstimation.from_pretrained(MODEL, { device: 'webgpu', dtype: 'q4f16' });
        this.status = 'webgpu';
      }
    })().catch((e) => { this.status = 'failed'; this.error = String((e as Error)?.stack ?? e).slice(0, 800); throw e; });
    return this.loading;
  }

  /** Relief (0..1, nearest = 1) around the object picked at `seed`, as a function of raw-normalised coords. */
  async reliefAround(bm: ImageBitmap, conf: Mask, seed: V2, base: string): Promise<((nx: number, ny: number) => number) | null> {
    await this.load(base);
    void seed;
    const W = bm.width, H = bm.height;
    let x0 = conf.w, y0 = conf.h, x1 = -1, y1 = -1;
    for (let y = 0; y < conf.h; y += 2) for (let x = 0; x < conf.w; x += 2) if (conf.data[y * conf.w + x] > 0.5) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < 0) return null;
    const mx = (x1 - x0) * 0.2 + 8, my = (y1 - y0) * 0.2 + 8;
    const nx0 = Math.max(0, (x0 - mx) / conf.w), ny0 = Math.max(0, (y0 - my) / conf.h);
    const nx1 = Math.min(1, (x1 + mx) / conf.w), ny1 = Math.min(1, (y1 + my) / conf.h);
    const sw = Math.max(8, Math.round((nx1 - nx0) * W)), sh = Math.max(8, Math.round((ny1 - ny0) * H));
    const k = Math.min(1, 384 / Math.max(sw, sh));
    const cw = Math.max(8, Math.round(sw * k)), ch = Math.max(8, Math.round(sh * k));
    const c = new OffscreenCanvas(cw, ch);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bm, nx0 * W, ny0 * H, sw, sh, 0, 0, cw, ch);
    const img = new this.T.RawImage(new Uint8ClampedArray(g.getImageData(0, 0, cw, ch).data), cw, ch, 4).rgb();
    const inputs = await this.processor(img);
    const { predicted_depth } = await this.model(inputs);
    const dims: number[] = predicted_depth.dims;
    const dh = dims[dims.length - 2], dw = dims[dims.length - 1];
    const data: Float32Array = predicted_depth.data instanceof Float32Array ? predicted_depth.data : Float32Array.from(predicted_depth.data);
    // the processor resizes the crop to (dw, dh) without padding, so uv maps straight across
    const sample = (u: number, v: number) => {
      const x = Math.min(dw - 1, Math.max(0, u * (dw - 1))), y = Math.min(dh - 1, Math.max(0, v * (dh - 1)));
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      const at = (a: number, b: number) => data[Math.min(dh - 1, b) * dw + Math.min(dw - 1, a)];
      return (at(xi, yi) * (1 - fx) + at(xi + 1, yi) * fx) * (1 - fy) + (at(xi, yi + 1) * (1 - fx) + at(xi + 1, yi + 1) * fx) * fy;
    };
    // normalise over the object itself (robust percentiles); output is inverse depth: larger = nearer
    const vals: number[] = [];
    for (let y = 0; y < conf.h; y += 4) for (let x = 0; x < conf.w; x += 4) {
      if (conf.data[y * conf.w + x] < 0.6) continue;
      const u = (x / conf.w - nx0) / (nx1 - nx0), v = (y / conf.h - ny0) / (ny1 - ny0);
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) vals.push(sample(u, v));
    }
    if (vals.length < 10) return null;
    vals.sort((a, b) => a - b);
    const lo = vals[Math.floor(vals.length * 0.05)], hi = vals[Math.floor(vals.length * 0.95)];
    if (!(hi - lo > 1e-6)) return null;
    return (nx: number, ny: number) => {
      const u = (nx - nx0) / (nx1 - nx0), v = (ny - ny0) / (ny1 - ny0);
      return Math.max(0, Math.min(1, (sample(u, v) - lo) / (hi - lo)));
    };
  }
}
