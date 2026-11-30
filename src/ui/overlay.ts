import { BONES } from '../input/gestures';
import type { Hand } from '../input/hands';
import type { V2 } from '../util/math';
import { css } from './theme';

/** 2D feedback layer: hand skeletons, aim ring, air-drawing ink, blow meter, name tags. */
export class Overlay {
  readonly g: CanvasRenderingContext2D;
  w = 1; h = 1;
  constructor(readonly canvas: HTMLCanvasElement) { this.g = canvas.getContext('2d')!; }

  resize(w: number, h: number) {
    const dpr = Math.min(2, window.devicePixelRatio);
    this.w = w; this.h = h;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  clear() { this.g.clearRect(0, 0, this.w, this.h); }

  /** `skeleton`: draw the whole virtual hand (demo); with a real camera your own hand is visible, so only small cues are drawn. */
  hands(hands: Hand[], holding: Set<number>, skeleton: boolean) {
    const g = this.g;
    for (const h of hands) {
      const a = h.lost > 0 ? 0.3 : 0.85;
      g.lineCap = 'round';
      if (skeleton) {
        // a soft glove-like silhouette rather than a wireframe
        g.strokeStyle = `rgba(245,222,200,${a * 0.9})`;
        g.lineWidth = Math.max(6, h.size * 0.2);
        g.beginPath();
        for (const [i, j] of BONES) { g.moveTo(h.lm[i].x, h.lm[i].y); g.lineTo(h.lm[j].x, h.lm[j].y); }
        g.stroke();
        g.strokeStyle = `rgba(120,80,60,${a * 0.35})`;
        g.lineWidth = 1.5;
        g.stroke();
      }
      g.fillStyle = `rgba(255,250,240,${a})`;
      g.beginPath(); g.arc(h.lm[8].x, h.lm[8].y, Math.max(3, h.size * 0.045), 0, Math.PI * 2); g.fill();
      // pinch ring
      const r = Math.max(10, h.size * 0.22);
      g.lineWidth = 3;
      g.strokeStyle = h.pinching ? css('--brand-pink') : 'rgba(255,250,240,0.6)';
      g.beginPath(); g.arc(h.pinch.x, h.pinch.y, h.pinching ? r * 0.7 : r, 0, Math.PI * 2); g.stroke();
      if (holding.has(h.slot)) { g.fillStyle = css('--brand-pink'); g.beginPath(); g.arc(h.pinch.x, h.pinch.y, r * 0.35, 0, Math.PI * 2); g.fill(); }
    }
  }

  aimRing(p: V2, progress: number, t: number) {
    const g = this.g;
    const r = 30;
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(255,250,240,0.85)';
    g.setLineDash([6, 8]); g.lineDashOffset = -t * 30;
    g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    g.strokeStyle = css('--brand-pink'); g.lineWidth = 6;
    g.beginPath(); g.arc(p.x, p.y, r, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2); g.stroke();
    g.fillStyle = css('--brand-pink'); g.beginPath(); g.arc(p.x, p.y, 4, 0, Math.PI * 2); g.fill();
  }

  stroke(pts: V2[], t: number) {
    if (pts.length < 2) return;
    const g = this.g;
    g.lineJoin = 'round'; g.lineCap = 'round';
    const path = () => { g.beginPath(); g.moveTo(pts[0].x, pts[0].y); for (const p of pts) g.lineTo(p.x, p.y); };
    g.shadowColor = css('--brand-pink'); g.shadowBlur = 24;
    g.strokeStyle = css('--brand-pink'); g.lineWidth = 16; path(); g.stroke();
    g.shadowBlur = 0;
    g.strokeStyle = '#fffaf0'; g.lineWidth = 5; path(); g.stroke();
    // start marker pulses so you know where to close the loop
    const s = pts[0];
    g.strokeStyle = css('--brand-ochre'); g.lineWidth = 3;
    g.beginPath(); g.arc(s.x, s.y, 14 + Math.sin(t * 8) * 4, 0, Math.PI * 2); g.stroke();
  }

  blowMeter(c: V2, r: number, level: number, blow: number, t: number) {
    const g = this.g;
    g.lineWidth = 10; g.lineCap = 'round';
    g.strokeStyle = 'rgba(10,10,10,0.25)';
    g.beginPath(); g.arc(c.x, c.y, r, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = css('--brand-mint');
    g.beginPath(); g.arc(c.x, c.y, r, -Math.PI / 2, -Math.PI / 2 + level * Math.PI * 2); g.stroke();
    // breath ripples
    for (let k = 0; k < 3; k++) {
      const ph = (t * 1.6 + k / 3) % 1;
      g.strokeStyle = `rgba(255,250,240,${(1 - ph) * (0.25 + blow * 0.6)})`;
      g.lineWidth = 3;
      g.beginPath(); g.arc(c.x, c.y, r + 10 + ph * 40 * (0.4 + blow), 0, Math.PI * 2); g.stroke();
    }
  }

  tag(p: V2, text: string, alpha: number) {
    const g = this.g;
    g.save();
    g.globalAlpha = alpha;
    g.font = '600 15px Inter, "Segoe UI", Vazirmatn, Tahoma, system-ui, sans-serif';
    const w = g.measureText(text).width + 28;
    g.fillStyle = css('--canvas');
    g.beginPath(); g.roundRect(p.x - w / 2, p.y - 34, w, 30, 15); g.fill();
    g.fillStyle = css('--ink'); g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, p.x, p.y - 19);
    g.restore();
  }

  /** Comic-book impact word that pops in, wobbles and fades. `age` in seconds. */
  comic(p: V2, text: string, age: number, rot: number, color: string) {
    const g = this.g;
    const life = 1.4;
    if (age > life) return;
    const pop = age < 0.12 ? 0.4 + (age / 0.12) * 0.9 : 1.3 - Math.min(0.3, (age - 0.12) * 1.5);
    const alpha = age > life - 0.35 ? (life - age) / 0.35 : 1;
    g.save();
    g.globalAlpha = Math.max(0, alpha);
    g.translate(p.x, p.y - age * 30);
    g.rotate(rot);
    g.scale(pop, pop);
    g.font = '900 64px Inter, "Segoe UI Black", "Arial Black", system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 14; g.strokeStyle = css('--ink'); g.strokeText(text, 4, 5);
    g.lineWidth = 12; g.strokeStyle = '#fffaf0'; g.strokeText(text, 0, 0);
    g.fillStyle = color; g.fillText(text, 0, 0);
    g.restore();
  }

  flash(alpha: number) {
    if (alpha <= 0) return;
    this.g.fillStyle = `rgba(255,250,240,${alpha})`;
    this.g.fillRect(0, 0, this.w, this.h);
  }
}
