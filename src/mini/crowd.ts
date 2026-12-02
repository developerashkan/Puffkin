import * as THREE from 'three';
import type { Critter } from '../modes/bodyWorld';
import type { VisionClient } from '../vision/client';
import type { Stage } from '../world/stage';
import { Avatar, Wardrobe } from './avatar';
import { headFrame, insetOval, toHead, toImage, type P3 } from './head';
import { cropFor, landmarksPx, scanFrame, type Scan } from './scan';

/** What the camera shows: raw (un-mirrored) frame and the face box in it. */
export interface Look { src: CanvasImageSource | null; face: { x: number; y: number; w: number; h: number } | null; vw: number; vh: number }

const GOOD = 0.72, SCAN = 512;

/**
 * The mini-yous in body mode: scans you (keeps the best frame seen), dresses every critter in the
 * result and keeps their faces moving with yours.
 */
export class Crowd {
  readonly scene = new THREE.Scene();
  wardrobe: Wardrobe | null = null;
  scan: Scan | null = null;
  private avatars = new Map<number, { a: Avatar; shadow: THREE.Mesh }>();
  private scanT = 0;
  private liveT = 0;
  private busy = false;
  private cv = document.createElement('canvas');
  private live = document.createElement('canvas');
  private faceNow: P3[] | null = null;
  private sun: THREE.DirectionalLight; private hemi: THREE.HemisphereLight;
  private blob: THREE.MeshBasicMaterial;
  /** Photo used when there is no camera (demo). */
  demoPhoto: HTMLImageElement | null = null;
  scans = 0;
  /** Where the face was last (raw-normalised), found by the mesh itself. */
  private box: { x: number; y: number; w: number; h: number } | null = null;
  private boxT = 0;

  /** Find the face in the whole frame (also when it has moved out of the crop). */
  private async locate(look: Look) {
    this.busy = true;
    try {
      const W = 640, H = Math.round((W * look.vh) / look.vw);
      const r = await this.vision.mesh(await createImageBitmap(look.src as ImageBitmapSource, { resizeWidth: W, resizeHeight: H, resizeQuality: 'medium' }), false);
      if (r?.lm) {
        let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
        for (let i = 0; i < 468; i++) { x0 = Math.min(x0, r.lm[i * 3]); x1 = Math.max(x1, r.lm[i * 3]); y0 = Math.min(y0, r.lm[i * 3 + 1]); y1 = Math.max(y1, r.lm[i * 3 + 1]); }
        this.box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      } else if (r) this.box = null;
    } finally { this.busy = false; }
  }

  constructor(private vision: VisionClient) {
    this.hemi = new THREE.HemisphereLight(0xfffaf0, 0x8a7a6a, 0.5);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.7); this.sun.position.set(2.5, 7, 6);
    this.scene.add(this.hemi, this.sun);
    const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d')!;
    const q = g.createRadialGradient(32, 32, 2, 32, 32, 32); q.addColorStop(0, 'rgba(0,0,0,.55)'); q.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = q; g.fillRect(0, 0, 64, 64);
    this.blob = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false });
    this.cv.width = this.cv.height = SCAN; this.live.width = this.live.height = 256;
  }

  get ready() { return !!this.wardrobe; }

  enterDemo() {
    if (this.demoPhoto) return;
    const im = new Image(); im.src = `${import.meta.env.BASE_URL}faces/woman.jpg`; this.demoPhoto = im;
  }

  /** Mirrored square crop of head and chest (so the minis match the mirror you see). */
  private grab(look: Look): boolean {
    const g = this.cv.getContext('2d')!;
    if (look.src && look.face) {
      const c = cropFor(look.face, look.vw, look.vh);
      g.setTransform(-1, 0, 0, 1, SCAN, 0); g.fillStyle = '#808080'; g.fillRect(0, 0, SCAN, SCAN);
      g.drawImage(look.src, c.x, c.y, c.side, c.side, 0, 0, SCAN, SCAN);
      g.setTransform(1, 0, 0, 1, 0, 0);
      return true;
    }
    const im = this.demoPhoto;
    if (!look.src && im?.complete && im.naturalWidth) {
      g.fillStyle = '#8a8d92'; g.fillRect(0, 0, SCAN, SCAN); g.drawImage(im, SCAN * 0.18, SCAN * 0.06, SCAN * 0.64, SCAN * 0.64);
      return true;
    }
    return false;
  }

  private async tryScan() {
    this.busy = true;
    try {
      const s = await scanFrame(this.cv, this.vision);
      this.scans++; this.scanT = this.scan ? 3 : 0.4; // counted from the end, so faces get their turn
      if (s && s.quality > 0.25 && (!this.scan || s.quality > this.scan.quality + 0.06)) {
        this.scan = s; this.wardrobe = new Wardrobe(s); this.faceNow = null;
        this.clear();
      }
    } finally { this.busy = false; }
  }

  /** The face on every mini follows yours. Only while you face the camera. */
  private async express() {
    this.busy = true;
    try {
      const w = this.wardrobe;
      const snap = await createImageBitmap(this.cv);
      const r = await this.vision.mesh(await createImageBitmap(this.cv), false);
      if (r?.lm && w && w === this.wardrobe) {
        const p = landmarksPx(r.lm, SCAN, SCAN), f = headFrame(p);
        if (Math.abs(f.yaw) < 0.4 && Math.abs(f.pitch) < 0.45) {
          const face = p.map((q) => toHead(f, q));
          this.faceNow = this.faceNow ? this.faceNow.map((o, i) => [0, 1, 2].map((k) => o[k] + (face[i][k] - o[k]) * 0.55) as P3) : face;
          const span = 1.7, c0 = toImage(f, [0, 0.1, 0.2]), side = span / f.s, x = c0[0] - side / 2, y = -c0[1] - side / 2;
          this.live.getContext('2d')!.drawImage(snap, x, y, side, side, 0, 0, 256, 256);
          const uv = new Float32Array(468 * 2);
          p.forEach((q, i) => uv.set([(q[0] - x) / side, 1 - (-q[1] - y) / side], i * 2));
          insetOval(uv);
          w.setExpression(this.faceNow, uv, this.live);
        }
      }
      snap.close();
    } finally { this.busy = false; }
  }

  update(critters: Critter[], cell: number, stage: Stage, look: Look, speed: number, dt: number) {
    this.scanT -= dt; this.liveT -= dt; this.boxT -= dt;
    if (look.src) look = { ...look, face: this.box };
    if (!this.busy && look.src && this.boxT <= 0) { this.boxT = this.box ? 0.8 : 0.3; void this.locate(look); }
    if (!this.busy) {
      const needScan = !this.scan || (this.scan.quality < GOOD && this.scans < 25);
      if (needScan && this.scanT <= 0) { this.scanT = this.scan ? 3 : 0.4; if (this.grab(look)) void this.tryScan(); }
      else if (this.wardrobe && look.src && this.liveT <= 0) { this.liveT = 0.1; if (this.grab(look)) void this.express(); }
    }
    this.scene.environment = stage.scene.environment; this.scene.environmentIntensity = 0.6;
    this.hemi.color.copy(stage.hemi.color); this.hemi.groundColor.copy(stage.hemi.groundColor); this.sun.color.copy(stage.sun.color);
    if (!this.wardrobe) return;
    const seen = new Set<number>(), upp = stage.unitsPerPx(0);
    const H = cell * Crowd.CELLS * upp;
    for (const c of critters) {
      if (c.state === 'dead' || (c.state === 'saved' && c.t > 0.5)) continue;
      seen.add(c.id);
      let e = this.avatars.get(c.id);
      if (!e) {
        const a = new Avatar(this.wardrobe), shadow = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.09), this.blob);
        this.scene.add(a.root, shadow); e = { a, shadow }; this.avatars.set(c.id, e); a.yaw = c.dir * 1.12;
      }
      const v = 0.94 + ((c.id * 9301) % 100) / 900;
      const p = stage.screenToWorld(c.x * cell, c.y * cell, 0);
      e.a.root.position.copy(p); e.a.root.scale.setScalar(H * v * (c.state === 'saved' ? Math.max(0.01, 1 - c.t * 2) : 1));
      e.shadow.position.set(p.x, p.y + 0.004, 0.0); e.shadow.scale.setScalar(H * v); e.shadow.visible = c.state === 'walk'; e.shadow.renderOrder = -1;
      e.a.update({ dist: c.stepPhase / Crowd.CELLS / v / Math.sin(1.12), speed, dir: c.dir, state: c.state, t: c.t, seed: c.id * 2.1 }, dt);
    }
    for (const [id, e] of this.avatars) if (!seen.has(id)) { this.scene.remove(e.a.root, e.shadow); e.shadow.geometry.dispose(); this.avatars.delete(id); }
  }
  /** Height of a mini in world cells. */
  static CELLS = 11;

  clear() { for (const e of this.avatars.values()) { this.scene.remove(e.a.root, e.shadow); e.shadow.geometry.dispose(); } this.avatars.clear(); }
}
