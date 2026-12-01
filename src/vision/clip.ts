/**
 * Zero-shot "what is this object?" with MobileCLIP-S0 (image encoder, 12 MB, on-device).
 * The text side is precomputed for a vocabulary of desk objects (public/models/mobileclip_s0/
 * labels.json), so only the image is encoded here. Far more reliable than an ImageNet classifier
 * for everyday things: a mug, a watch, a phone.
 */
import * as ort from 'onnxruntime-web';

interface Labels { dim: number; labels: { label: string; id: string }[]; emb: number[][] }

export class Clip {
  private session: ort.InferenceSession | null = null;
  private labels: Labels | null = null;
  private emb: Float32Array[] = [];
  status: 'off' | 'ready' | 'missing' = 'off';
  error = '';

  async load(base: string) {
    if (this.status !== 'off') return;
    try {
      ort.env.wasm.wasmPaths = `${base}ort/`;
      const [lab, model] = await Promise.all([
        fetch(`${base}models/mobileclip_s0/labels.json`).then((r) => { if (!r.ok) throw new Error('labels missing'); return r.json(); }),
        // fp16 weights (23 MB): the 8-bit export of this model is badly degraded
        fetch(`${base}models/mobileclip_s0/onnx/vision_model_fp16.onnx`).then((r) => { if (!r.ok) throw new Error('model missing'); return r.arrayBuffer(); }),
      ]);
      this.labels = lab;
      this.emb = lab.emb.map((v: number[]) => Float32Array.from(v));
      this.session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'] });
      this.status = 'ready';
    } catch (e) {
      this.status = 'missing';
      this.error = String((e as Error)?.message ?? e);
    }
  }

  /** RGBA image (alpha < 128 = not the object, shown on white) → label guesses, best first. */
  async classify(img: { w: number; h: number; data: Uint8ClampedArray }): Promise<{ name: string; score: number }[]> {
    if (!this.session || !this.labels) return [];
    const S = 256;
    // shortest edge → 256, centre crop (as the model was trained), object on white
    const src = new OffscreenCanvas(img.w, img.h);
    const sd = new ImageData(new Uint8ClampedArray(img.data), img.w, img.h);
    for (let i = 0; i < img.w * img.h; i++) if (sd.data[i * 4 + 3] < 128) { sd.data[i * 4] = sd.data[i * 4 + 1] = sd.data[i * 4 + 2] = 255; sd.data[i * 4 + 3] = 255; }
    src.getContext('2d')!.putImageData(sd, 0, 0);
    // pad to a square first so the whole object stays in the crop
    const side = Math.max(img.w, img.h);
    const c = new OffscreenCanvas(S, S);
    const g = c.getContext('2d')!;
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, S, S);
    const k = S / side;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, (S - img.w * k) / 2, (S - img.h * k) / 2, img.w * k, img.h * k);
    const px = g.getImageData(0, 0, S, S).data;
    const t = new Float32Array(3 * S * S);
    for (let i = 0; i < S * S; i++) { t[i] = px[i * 4] / 255; t[S * S + i] = px[i * 4 + 1] / 255; t[2 * S * S + i] = px[i * 4 + 2] / 255; }
    const inName = this.session.inputNames[0];
    const out = await this.session.run({ [inName]: new ort.Tensor('float32', t, [1, 3, S, S]) });
    const e = (out.image_embeds ?? out[this.session.outputNames[0]]).data as Float32Array;
    let n = 0; for (let i = 0; i < e.length; i++) n += e[i] * e[i];
    n = Math.sqrt(n) || 1;
    const logits = this.emb.map((v) => { let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * e[i]; return (s / n) * 100; });
    const mx = Math.max(...logits);
    const ex = logits.map((l) => Math.exp(l - mx));
    const sum = ex.reduce((a, b) => a + b, 0);
    const best = new Map<string, number>();
    this.labels.labels.forEach((l, i) => best.set(l.id, Math.max(best.get(l.id) ?? 0, ex[i] / sum)));
    return [...best.entries()].map(([name, score]) => ({ name, score })).sort((a, b) => b.score - a.score);
  }
}
