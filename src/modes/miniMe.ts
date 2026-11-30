import type { Critter } from './bodyWorld';

/**
 * Chibi "mini-me" critters for body mode: the player's live face (cropped from the camera every
 * frame, so they smile when you smile) on a little body wearing the player's actual shirt, plus
 * pants, sneakers, swinging arms and a bouncy stride. Without a camera a cartoon default is used.
 */
export interface Look {
  /** Raw (un-mirrored) camera frame, or null in the demo. */
  src: CanvasImageSource | null;
  /** Face box, raw-normalised. */
  face: { x: number; y: number; w: number; h: number } | null;
  vw: number; vh: number;
}

const DEFAULT_SHIRTS = ['#ff4d8b', '#38c8ff', '#e8b94a', '#a4d4c5', '#b8a4ed', '#ff6b5a'];
const PANTS = ['#3b5b8a', '#2f3e57', '#4a4a4a', '#5a6f9c'];
const HAIR = ['#3a2a20', '#1d1a18', '#6b4a2b', '#c59a5b'];

export class MiniMe {
  private shirtCanvas = document.createElement('canvas');
  private faceCanvas = document.createElement('canvas');
  private probe = document.createElement('canvas');
  shirtColor = '#38c8ff';
  skinColor = '#f2c9a0';
  hairColor = '#3a2a20';
  pantsColor = '#3b5b8a';
  private colourT = 0;
  private hasLive = false;

  constructor() {
    this.shirtCanvas.width = 96; this.shirtCanvas.height = 64;
    this.faceCanvas.width = this.faceCanvas.height = 96;
    this.probe.width = this.probe.height = 8;
  }

  /** Grab this frame's face and shirt crops (cheap: two small drawImage calls). */
  update(look: Look, dt: number) {
    this.hasLive = !!(look.src && look.face);
    if (!this.hasLive || !look.src || !look.face) return;
    const f = look.face, W = look.vw, H = look.vh;
    // face: a square around the detected box, a bit larger to include hair and chin
    const fs = Math.max(f.w * W, f.h * H) * 1.45;
    const fcx = (f.x + f.w / 2) * W, fcy = (f.y + f.h / 2) * H - fs * 0.04;
    const fg = this.faceCanvas.getContext('2d')!;
    fg.clearRect(0, 0, 96, 96);
    // mirrored like the selfie view
    fg.save(); fg.translate(96, 0); fg.scale(-1, 1);
    fg.drawImage(look.src, fcx - fs / 2, fcy - fs / 2, fs, fs, 0, 0, 96, 96);
    fg.restore();
    // shirt: the chest just below the chin
    const sw = f.w * W * 2.2, sh = f.h * H * 1.3;
    const sx = (f.x + f.w / 2) * W - sw / 2, sy = (f.y + f.h) * H + f.h * H * 0.25;
    const sg = this.shirtCanvas.getContext('2d')!;
    sg.save(); sg.translate(96, 0); sg.scale(-1, 1);
    sg.drawImage(look.src, Math.max(0, sx), Math.min(H - 2, sy), Math.min(W, sw), Math.max(2, Math.min(H - sy, sh)), 0, 0, 96, 64);
    sg.restore();
    this.colourT -= dt;
    if (this.colourT <= 0) {
      this.colourT = 0.5;
      const pg = this.probe.getContext('2d', { willReadFrequently: true })!;
      const avg = (src: HTMLCanvasElement, x: number, y: number, w: number, h: number) => {
        pg.clearRect(0, 0, 8, 8); pg.drawImage(src, x, y, w, h, 0, 0, 8, 8);
        const d = pg.getImageData(0, 0, 8, 8).data;
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < 64; i++) { r += d[i * 4]; g += d[i * 4 + 1]; b += d[i * 4 + 2]; }
        return `rgb(${Math.round(r / 64)},${Math.round(g / 64)},${Math.round(b / 64)})`;
      };
      this.shirtColor = avg(this.shirtCanvas, 10, 10, 76, 44);
      this.skinColor = avg(this.faceCanvas, 36, 44, 24, 18);
      this.hairColor = avg(this.faceCanvas, 30, 2, 36, 8);
    }
  }

  draw(g: CanvasRenderingContext2D, cr: Critter, px: number, py: number, cell: number, alpha: number) {
    const S = cell * 7.6; // total height, feet at (px, py)
    const walking = cr.state === 'walk';
    const falling = cr.state === 'fall';
    const ph = cr.stepPhase;
    const bob = walking ? Math.abs(Math.sin(ph)) * S * 0.05 : 0;
    const v = cr.id * 9301 % 233280 / 233280; // stable per-critter variety
    const shirt = this.hasLive ? this.shirtColor : DEFAULT_SHIRTS[cr.id % DEFAULT_SHIRTS.length];
    const pants = this.hasLive ? this.pantsColor : PANTS[cr.id % PANTS.length];
    g.save();
    g.globalAlpha = alpha;
    g.translate(px, py - bob);
    if (cr.state === 'saved') { g.translate(0, -S * 0.5); g.rotate(cr.t * 10); g.translate(0, S * 0.5); }
    g.scale(cr.dir * (0.92 + v * 0.16), 0.92 + v * 0.16);
    g.lineCap = 'round'; g.lineJoin = 'round';
    const legL = S * 0.26, hipY = -legL - S * 0.02;
    // legs (pants) + sneakers
    for (const side of [-1, 1]) {
      const swing = falling ? Math.sin(cr.t * 20 + side) * 0.5 : walking ? Math.sin(ph + (side > 0 ? 0 : Math.PI)) * 0.55 : 0;
      const hx = side * S * 0.07;
      const fx = hx + Math.sin(swing) * legL, fy = hipY + Math.cos(swing) * legL;
      g.strokeStyle = pants; g.lineWidth = S * 0.1;
      g.beginPath(); g.moveTo(hx, hipY); g.lineTo(fx, fy); g.stroke();
      // sneaker
      g.fillStyle = '#fffaf0';
      g.beginPath(); g.ellipse(fx + S * 0.035, fy + S * 0.015, S * 0.075, S * 0.045, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#2b2b2b';
      g.fillRect(fx - S * 0.04, fy + S * 0.04, S * 0.15, S * 0.018);
      g.fillStyle = '#ff4d8b';
      g.fillRect(fx - S * 0.005, fy - S * 0.005, S * 0.05, S * 0.012);
    }
    // torso (the player's own shirt)
    const tw = S * 0.34, th = S * 0.3, ty = hipY - th + S * 0.02;
    // arms behind/in front swing opposite to legs
    const armSwing = falling ? -2.4 : walking ? Math.sin(ph) * 0.6 : 0.15;
    for (const side of [-1, 1]) {
      const a = side > 0 ? armSwing : -armSwing;
      const sx = side * tw * 0.48, sy = ty + S * 0.05;
      const hx = sx + Math.sin(a) * S * 0.2 * side, hy = sy + Math.cos(a) * S * 0.2;
      g.strokeStyle = shirt; g.lineWidth = S * 0.08;
      g.beginPath(); g.moveTo(sx, sy); g.lineTo(hx, hy); g.stroke();
      g.fillStyle = this.skinColor;
      g.beginPath(); g.arc(hx, hy, S * 0.04, 0, Math.PI * 2); g.fill();
    }
    g.save();
    g.beginPath(); g.roundRect(-tw / 2, ty, tw, th, S * 0.07); g.clip();
    if (this.hasLive) g.drawImage(this.shirtCanvas, -tw / 2, ty, tw, th);
    else {
      g.fillStyle = shirt; g.fillRect(-tw / 2, ty, tw, th);
      g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(-tw / 2, ty + th * 0.35, tw, th * 0.14);
    }
    const shade = g.createLinearGradient(-tw / 2, 0, tw / 2, 0);
    shade.addColorStop(0, 'rgba(0,0,0,0.18)'); shade.addColorStop(0.45, 'rgba(255,255,255,0.08)'); shade.addColorStop(1, 'rgba(0,0,0,0.22)');
    g.fillStyle = shade; g.fillRect(-tw / 2, ty, tw, th);
    g.restore();
    // head: the player's face wrapped on a sphere that turns toward where it walks (it looks ahead,
    // not at you); hair shows on the back of the head as it turns
    const hr = S * 0.25, hy = ty - hr * 0.9;
    const tilt = walking ? Math.sin(ph) * 0.05 : falling ? Math.sin(cr.t * 14) * 0.2 : 0;
    const yaw = cr.state === 'saved' ? 0 : falling ? Math.sin(cr.t * 9) * 0.5 : walking ? 0.78 + Math.sin(ph * 0.5) * 0.06 : 0.3 + Math.sin(cr.t * 0.7 + cr.id) * 0.25;
    g.save();
    g.translate(0, hy); g.rotate(tilt);
    g.scale(cr.dir, 1); // back to screen orientation so the face isn't mirrored; yaw follows the walk
    this.drawHead(g, hr, yaw * cr.dir, this.hasLive ? this.faceCanvas : this.cartoonCanvas(cr), this.hasLive ? this.hairColor : HAIR[cr.id % HAIR.length], falling);
    g.restore();
    g.restore();    g.restore();
  }

  private cartoons = new Map<number, HTMLCanvasElement>();
  /** A cartoon face texture (demo, no camera), drawn once per style. */
  private cartoonCanvas(cr: Critter) {
    const key = cr.id % 4;
    let cv = this.cartoons.get(key);
    if (!cv) {
      cv = document.createElement('canvas'); cv.width = cv.height = 96;
      const g = cv.getContext('2d')!;
      g.fillStyle = '#f2c9a0'; g.fillRect(0, 0, 96, 96);
      g.translate(48, 52);
      this.cartoonFace(g, 40, { ...cr, id: key } as Critter, false);
      this.cartoons.set(key, cv);
    }
    return cv;
  }

  /** Face texture wrapped on a sphere (vertical strips by longitude), shaded, with hair behind. */
  private drawHead(g: CanvasRenderingContext2D, r: number, yaw: number, face: CanvasImageSource, hair: string, scared: boolean) {
    void scared;
    // back of the head / hair
    g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2);
    g.fillStyle = hair; g.fill();
    g.save(); g.clip();
    const L = 1.2; // the face texture spans ±69° of longitude
    const N = 30;
    for (let i = 0; i < N; i++) {
      const l0 = -L + (2 * L * i) / N, l1 = -L + (2 * L * (i + 1)) / N;
      const a0 = l0 + yaw, a1 = l1 + yaw, am = (a0 + a1) / 2;
      if (Math.cos(am) <= 0.02) continue; // facing away
      const x0 = r * Math.sin(Math.max(-Math.PI / 2, a0)), x1 = r * Math.sin(Math.min(Math.PI / 2, a1));
      if (x1 <= x0) continue;
      const sx = (i / N) * 96, sw = 96 / N;
      g.drawImage(face, sx, 0, sw + 0.6, 96, x0, -r * 1.06, x1 - x0 + 0.6, r * 2.12);
      // light falls off toward the limb of the sphere
      g.fillStyle = `rgba(20,10,10,${(1 - Math.cos(am)) * 0.45})`;
      g.fillRect(x0, -r * 1.06, x1 - x0 + 0.6, r * 2.12);
    }
    // the ear on the side we see as the head turns
    const earA = yaw > 0 ? yaw - Math.PI / 2 * 1.02 : yaw + Math.PI / 2 * 1.02;
    if (Math.cos(earA) > 0.05) {
      g.fillStyle = this.skinColor;
      g.beginPath(); g.ellipse(r * Math.sin(earA), r * 0.08, r * 0.13 * Math.cos(earA) + 1, r * 0.22, 0, 0, Math.PI * 2); g.fill();
    }
    // sphere shading: top-left light, darker rim
    const sh = g.createRadialGradient(-r * 0.35, -r * 0.45, r * 0.1, 0, 0, r * 1.05);
    sh.addColorStop(0, 'rgba(255,255,255,0.22)'); sh.addColorStop(0.55, 'rgba(255,255,255,0)'); sh.addColorStop(1, 'rgba(0,0,0,0.35)');
    g.fillStyle = sh; g.fillRect(-r, -r, r * 2, r * 2);
    g.restore();
    g.lineWidth = Math.max(1.2, r * 0.05); g.strokeStyle = 'rgba(10,10,10,0.45)';
    g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke();
  }
  private cartoonFace(g: CanvasRenderingContext2D, r: number, cr: Critter, scared: boolean) {
    g.fillStyle = HAIR[cr.id % HAIR.length];
    g.beginPath(); g.arc(0, -r * 0.35, r * 1.02, Math.PI, 0); g.fill();
    g.fillStyle = '#0a0a0a';
    for (const s of [-1, 1]) { g.beginPath(); g.ellipse(s * r * 0.33, r * 0.05, r * 0.09, r * (scared ? 0.16 : 0.12), 0, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#fff';
    for (const s of [-1, 1]) { g.beginPath(); g.arc(s * r * 0.3, -r * 0.0, r * 0.035, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = 'rgba(255,120,140,0.45)';
    for (const s of [-1, 1]) { g.beginPath(); g.ellipse(s * r * 0.55, r * 0.3, r * 0.13, r * 0.08, 0, 0, Math.PI * 2); g.fill(); }
    g.strokeStyle = '#3a0d1c'; g.lineWidth = r * 0.08;
    g.beginPath();
    if (scared) g.ellipse(0, r * 0.42, r * 0.12, r * 0.16, 0, 0, Math.PI * 2);
    else g.arc(0, r * 0.25, r * 0.22, Math.PI * 0.15, Math.PI * 0.85);
    g.stroke();
  }
}
