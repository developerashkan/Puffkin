import {
  FilesetResolver,
  HandLandmarker,
  ImageSegmenter,
  InteractiveSegmenterLegacy,
  type HandLandmarkerResult,
} from '@mediapipe/tasks-vision';

type Fileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
const base = import.meta.env.BASE_URL;

/**
 * All MediaPipe models are served from /public (no CDN, no network after install).
 * Each task loads lazily; GPU delegate first, CPU fallback.
 */
export class Vision {
  private fileset?: Promise<Fileset>;
  hands?: HandLandmarker;
  cutter?: InteractiveSegmenterLegacy;
  person?: ImageSegmenter;
  private loading = new Map<string, Promise<unknown>>();

  private files() {
    this.fileset ??= FilesetResolver.forVisionTasks(`${base}wasm`);
    return this.fileset;
  }

  private once<T>(key: string, make: () => Promise<T>): Promise<T> {
    if (!this.loading.has(key)) this.loading.set(key, make());
    return this.loading.get(key) as Promise<T>;
  }

  private async withDelegate<T>(make: (delegate: 'GPU' | 'CPU') => Promise<T>): Promise<T> {
    try { return await make('GPU'); } catch (e) {
      console.warn('[puffkin] GPU delegate failed, using CPU', e);
      return make('CPU');
    }
  }

  loadHands() {
    return this.once('hands', async () => {
      const fs = await this.files();
      this.hands = await this.withDelegate((delegate) => HandLandmarker.createFromOptions(fs, {
        baseOptions: { modelAssetPath: `${base}models/hand_landmarker.task`, delegate },
        runningMode: 'VIDEO', numHands: 2,
        minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
      }));
      return this.hands;
    });
  }

  loadCutter() {
    return this.once('cutter', async () => {
      const fs = await this.files();
      this.cutter = await this.withDelegate((delegate) => InteractiveSegmenterLegacy.createFromOptions(fs, {
        baseOptions: { modelAssetPath: `${base}models/magic_touch.tflite`, delegate },
        outputConfidenceMasks: true, outputCategoryMask: false,
      }));
      return this.cutter;
    });
  }

  loadPerson() {
    return this.once('person', async () => {
      const fs = await this.files();
      this.person = await this.withDelegate((delegate) => ImageSegmenter.createFromOptions(fs, {
        baseOptions: { modelAssetPath: `${base}models/selfie_segmenter.tflite`, delegate },
        runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
      }));
      return this.person;
    });
  }

  detectHands(src: TexImageSource, tMs: number): HandLandmarkerResult | null {
    if (!this.hands) return null;
    return this.hands.detectForVideo(src, tMs);
  }

  /** Object under a normalised keypoint → confidence mask (copied out of MediaPipe). */
  cutAt(src: TexImageSource, nx: number, ny: number): { w: number; h: number; data: Float32Array } | null {
    if (!this.cutter) return null;
    const r = this.cutter.segment(src, { keypoint: { x: nx, y: ny } });
    const m = r.confidenceMasks?.[0];
    if (!m) return null;
    const out = { w: m.width, h: m.height, data: new Float32Array(m.getAsFloat32Array()) };
    r.close();
    return out;
  }

  /** Person probability mask for the frame (small input → fast). */
  segmentPerson(src: TexImageSource, tMs: number): { w: number; h: number; data: Float32Array } | null {
    if (!this.person) return null;
    const r = this.person.segmentForVideo(src, tMs);
    const m = r.confidenceMasks?.[0];
    if (!m) { r.close(); return null; }
    const out = { w: m.width, h: m.height, data: new Float32Array(m.getAsFloat32Array()) };
    r.close();
    return out;
  }
}
