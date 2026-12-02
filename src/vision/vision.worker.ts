/// <reference lib="webworker" />
import { FaceDetector, FaceLandmarker, FilesetResolver, HandLandmarker, ImageClassifier, ImageSegmenter, InteractiveSegmenterLegacy } from '@mediapipe/tasks-vision';
import { buildFromCut, type BuildPayload } from './buildCore';
import { bodyTransfer } from '../creature/body';
import { Depth } from './depth';
import { Clip } from './clip';

/**
 * Every ML model runs here, off the main thread: hand landmarks, the object cutout, person
 * segmentation, face detection and monocular depth — plus the whole object → creature build.
 * The page keeps rendering at full rate while any of it works (or compiles shaders the first time).
 */
type Fileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
let fs: Fileset;
let base = '/';
let hands: HandLandmarker | undefined;
let cutter: InteractiveSegmenterLegacy | undefined;
let person: ImageSegmenter | undefined;
let face: FaceDetector | undefined;
let classifier: ImageClassifier | undefined;
let mesh: FaceLandmarker | undefined;
let cutPerson: ImageSegmenter | undefined;
const depth = new Depth();
const clip = new Clip();
const scratch = new OffscreenCanvas(4, 4);
const sctx = scratch.getContext('2d', { willReadFrequently: true })!;
const delegates: Record<string, string> = {};

// MediaPipe clears self.ModuleFactory after creating each task, and in a module worker the loader
// is an ES module that won't re-run on a second import — so every task after the first would fail
// with "ModuleFactory not set". Keep the factory and put it back before each creation.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let moduleFactory: any = null;
async function ensureFactory() {
  const g = self as unknown as { ModuleFactory?: unknown };
  if (!moduleFactory) {
    if (!g.ModuleFactory) await import(/* @vite-ignore */ fs.wasmLoaderPath);
    moduleFactory = g.ModuleFactory;
  }
  g.ModuleFactory = moduleFactory;
}

async function withDelegate<T>(name: string, make: (d: 'GPU' | 'CPU') => Promise<T>, prefer: 'GPU' | 'CPU' = 'GPU'): Promise<T> {
  const other = prefer === 'GPU' ? 'CPU' : 'GPU';
  try { await ensureFactory(); const t = await make(prefer); delegates[name] = prefer; return t; } catch {
    await ensureFactory();
    const t = await make(other); delegates[name] = other; return t;
  }
}

/** A small image with a blob on it: running each model once compiles its GPU kernels up front. */
function warmImage(): OffscreenCanvas {
  const c = new OffscreenCanvas(256, 256);
  const g = c.getContext('2d')!;
  g.fillStyle = '#c9b8a0'; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#2c7a8c'; g.beginPath(); g.arc(128, 140, 60, 0, Math.PI * 2); g.fill();
  return c;
}

async function init(want: { hands: boolean; person: boolean; face: boolean; mesh?: boolean }) {
  fs ??= await FilesetResolver.forVisionTasks(`${base}wasm`, true);
  const warm = warmImage();
  const t0 = performance.now();
  if (!cutter) {
    // The cutout runs rarely and asynchronously: CPU (XNNPACK, on this worker thread) keeps the
    // GPU free for rendering, so creating a creature never makes the frame rate hiccup.
    cutter = await withDelegate('cutter', (delegate) => InteractiveSegmenterLegacy.createFromOptions(fs, {
      baseOptions: { modelAssetPath: `${base}models/magic_touch.tflite`, delegate }, outputConfidenceMasks: true, outputCategoryMask: false,
    }), 'CPU');
    cutter.segment(warm, { keypoint: { x: 0.5, y: 0.55 } }).close();
  }
  // what is the object? (a mug, a watch, a phone…) — gives each creature its form and persona
  await clip.load(base);
  if (clip.status === 'ready') { const c = 32; await clip.classify({ w: c, h: c, data: new Uint8ClampedArray(c * c * 4).fill(200) }); delegates.clip = 'wasm'; }
  else if (!classifier) {
    delegates.clip = `missing: ${clip.error}`;
    classifier = await withDelegate('classifier', (delegate) => ImageClassifier.createFromOptions(fs, {
      baseOptions: { modelAssetPath: `${base}models/efficientnet_lite0.tflite`, delegate }, maxResults: 5,
    }), 'CPU').catch((e) => { delegates.classifier = `failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`; return undefined; });
  }
  if (want.hands && !hands) {
    hands = await withDelegate('hands', (delegate) => HandLandmarker.createFromOptions(fs, {
      baseOptions: { modelAssetPath: `${base}models/hand_landmarker.task`, delegate },
      runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    }));
    hands.detectForVideo(warm, 1);
  }
  if (want.person && !person) {
    person = await withDelegate('person', (delegate) => ImageSegmenter.createFromOptions(fs, {
      baseOptions: { modelAssetPath: `${base}models/selfie_segmenter.tflite`, delegate },
      runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
    }));
    person.segmentForVideo(warm, 1).close();
  }
  if (want.face && !face) {
    face = await withDelegate('face', (delegate) => FaceDetector.createFromOptions(fs, {
      baseOptions: { modelAssetPath: `${base}models/blaze_face_short_range.tflite`, delegate }, runningMode: 'VIDEO', minDetectionConfidence: 0.5,
    }));
    face.detectForVideo(warm, 1);
  }
  if (want.mesh && !mesh) {
    mesh = await withDelegate('mesh', (delegate) => FaceLandmarker.createFromOptions(fs, {
      baseOptions: { modelAssetPath: `${base}models/face_landmarker.task`, delegate }, runningMode: 'IMAGE', numFaces: 1,
    }));
    cutPerson = await withDelegate('cutPerson', (delegate) => ImageSegmenter.createFromOptions(fs, {
      baseOptions: { modelAssetPath: `${base}models/selfie_segmenter.tflite`, delegate }, runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false,
    }));
  }
  return { delegates, warmMs: Math.round(performance.now() - t0) };
}

function pixels(bm: ImageBitmap) {
  if (scratch.width !== bm.width || scratch.height !== bm.height) { scratch.width = bm.width; scratch.height = bm.height; }
  sctx.drawImage(bm, 0, 0);
  return sctx.getImageData(0, 0, bm.width, bm.height);
}

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer);
let lastVideoTs = 0;
const ts = (t: number) => (lastVideoTs = Math.max(lastVideoTs + 1, Math.round(t)));

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  try {
    switch (m.type) {
      case 'init': {
        base = m.base;
        post({ id: m.id, ok: true, ...(await init(m.want)) });
        break;
      }
      case 'depth-warm': {
        // load + run the depth model once on the loading screen, so the first creature is quick
        await depth.load(base).catch(() => {});
        if (depth.status === 'wasm' || depth.status === 'webgpu') {
          const warm = warmImage();
          const bm = warm.transferToImageBitmap();
          const conf = { w: 64, h: 64, data: new Float32Array(64 * 64).map((_, i) => (Math.hypot((i % 64) - 32, Math.floor(i / 64) - 34) < 14 ? 1 : 0)) };
          await depth.reliefAround(bm, conf, { x: 0.5, y: 0.5 }, base).catch(() => null);
          bm.close();
        }
        post({ id: m.id, ok: true, depth: depth.status + (depth.error ? `: ${depth.error}` : '') });
        break;
      }
      case 'want': {
        post({ id: m.id, ok: true, ...(await init(m.want)) });
        break;
      }
      case 'hands': {
        const bm: ImageBitmap = m.bitmap;
        const r = hands ? hands.detectForVideo(bm, ts(m.ts)) : null;
        bm.close();
        post({ id: m.id, landmarks: r ? r.landmarks.map((l) => l.map((p) => [p.x, p.y, p.z])) : [] });
        break;
      }
      case 'person': {
        const bm: ImageBitmap = m.bitmap;
        if (!person) { bm.close(); post({ id: m.id, mask: null }); break; }
        const r = person.segmentForVideo(bm, ts(m.ts));
        bm.close();
        const mk = r.confidenceMasks?.[0];
        const data = mk ? new Float32Array(mk.getAsFloat32Array()) : null;
        const out = mk && data ? { w: mk.width, h: mk.height, data } : null;
        r.close();
        post({ id: m.id, mask: out }, out ? [out.data.buffer] : []);
        break;
      }
      case 'face': {
        const bm: ImageBitmap = m.bitmap;
        const W = bm.width, H = bm.height;
        const r = face ? face.detectForVideo(bm, ts(m.ts)) : null;
        bm.close();
        const best = r?.detections.sort((a, b) => (b.categories[0]?.score ?? 0) - (a.categories[0]?.score ?? 0))[0]?.boundingBox;
        post({ id: m.id, box: best ? { x: best.originX / W, y: best.originY / H, w: best.width / W, h: best.height / H } : null });
        break;
      }
      case 'mesh': {
        // the player's face surface; with `scan`, also a sharp person mask of the head and chest
        const bm: ImageBitmap = m.bitmap;
        const r = mesh ? mesh.detect(bm) : null;
        const lm = r?.faceLandmarks?.[0];
        let mask: { w: number; h: number; data: Float32Array } | null = null;
        if (lm && m.scan && cutPerson) {
          const q = cutPerson.segment(bm);
          const mk = q.confidenceMasks?.[0];
          if (mk) mask = { w: mk.width, h: mk.height, data: new Float32Array(mk.getAsFloat32Array()) };
          q.close();
        }
        bm.close();
        post({ id: m.id, lm: lm ? lm.flatMap((p) => [p.x, p.y, p.z]) : null, mask }, mask ? [mask.data.buffer] : []);
        break;
      }
      case 'build': {
        const bm: ImageBitmap = m.bitmap;
        const frame = pixels(bm);
        if (!cutter) await init({ hands: false, person: false, face: false });
        const r = cutter!.segment(bm, { keypoint: { x: m.seed.x, y: m.seed.y } });
        const mk = r.confidenceMasks?.[0];
        const conf = mk ? { w: mk.width, h: mk.height, data: new Float32Array(mk.getAsFloat32Array()) } : null;
        r.close();
        if (!conf) { bm.close(); post({ id: m.id, payload: { ok: false, reason: 'nothing' } }); break; }
        // monocular depth of the object's neighbourhood gives the creature the real object's 3D form
        let relief: ((nx: number, ny: number) => number) | undefined;
        if (m.useDepth) relief = (await depth.reliefAround(bm, conf, m.seed, base).catch((e) => { depth.error ||= String((e as Error)?.stack ?? e).slice(0, 800); return null; })) ?? undefined;
        bm.close();
        // what the object is: MobileCLIP zero-shot over desk objects; the ImageNet classifier if
        // that model isn't there (top guesses; identity picks the best)
        await clip.load(base);
        const classify = clip.status === 'ready' ? (img: { w: number; h: number; data: Uint8ClampedArray }) => clip.classify(img).catch(() => [])
          : classifier ? async (img: { w: number; h: number; data: Uint8ClampedArray }) => {
          try {
            const oc = new OffscreenCanvas(img.w, img.h);
            const og = oc.getContext('2d')!;
            og.fillStyle = '#ffffff'; og.fillRect(0, 0, oc.width, oc.height);
            const tc = new OffscreenCanvas(img.w, img.h);
            tc.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.w, img.h), 0, 0);
            og.drawImage(tc, 0, 0);
            return (classifier!.classify(oc).classifications[0]?.categories ?? []).map((c) => ({ name: c.categoryName.split(',')[0].trim(), score: c.score }));
          } catch { return []; }
        } : undefined;
        const payload: BuildPayload = await buildFromCut({
          conf, frame: { w: frame.width, h: frame.height, data: frame.data }, seed: m.seed, hands: m.hands, map: m.map, holeScale: m.holeScale, relief, classify,
        });
        const transfer: Transferable[] = [];
        if (payload.ok) {
          transfer.push(payload.tex.data.buffer, payload.thumb.data.buffer, ...bodyTransfer(payload.body));
          if (payload.hole) transfer.push(payload.hole.data.buffer);
        }
        post({ id: m.id, payload, depth: depth.status + (depth.error ? `: ${depth.error}` : '') }, transfer);
        break;
      }
    }
  } catch (err) {
    post({ id: m.id, error: String((err as Error)?.stack ?? err) });
  }
};
