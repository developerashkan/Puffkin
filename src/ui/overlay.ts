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

  /** Speech bubble above a creature (wraps, right-to-left for Persian). */
  bubble(p: V2, text: string, alpha: number) {
    const g = this.g;
    const rtl = /[؀-ۿ]/.test(text);
    g.save();
    g.globalAlpha = alpha;
    g.font = '600 15px Inter, "Segoe UI", Vazirmatn, Tahoma, system-ui, sans-serif';
    g.direction = rtl ? 'rtl' : 'ltr';
    const maxW = 240;
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (g.measureText(test).width > maxW && line) { lines.push(line); line = w; } else line = test;
    }
    if (line) lines.push(line);
    const lh = 20, pad = 12;
    const w = Math.min(maxW, Math.max(...lines.map((l) => g.measureText(l).width))) + pad * 2;
    const h = lines.length * lh + pad * 1.6;
    const x = Math.max(8, Math.min(this.w - w - 8, p.x - w / 2)), y = Math.max(70, p.y - h - 18);
    g.fillStyle = css('--canvas');
    g.shadowColor = 'rgba(0,0,0,0.18)'; g.shadowBlur = 14; g.shadowOffsetY = 4;
    g.beginPath(); g.roundRect(x, y, w, h, 16); g.fill();
    g.shadowBlur = 0; g.shadowOffsetY = 0;
    // tail
    const tx = Math.max(x + 18, Math.min(x + w - 18, p.x));
    g.beginPath(); g.moveTo(tx - 8, y + h - 1); g.lineTo(tx + 8, y + h - 1); g.lineTo(tx, y + h + 11); g.closePath(); g.fill();
    g.fillStyle = css('--ink'); g.textBaseline = 'top';
    g.textAlign = rtl ? 'right' : 'left';
    lines.forEach((l, i) => g.fillText(l, rtl ? x + w - pad : x + pad, y + pad * 0.8 + i * lh));
    g.restore();
  }

  /** Little thought icon: what a creature has decided to do on its own. */
  thought(p: V2, act: string, t: number) {
    const g = this.g;
    const y = p.y + Math.sin(t * 3) * 3;
    g.save();
    g.fillStyle = css('--canvas');
    g.beginPath(); g.arc(p.x, y, 14, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(p.x - 11, y + 16, 4, 0, Math.PI * 2); g.fill();
    g.translate(p.x, y);
    switch (act) {
      case 'fetch': case 'build':
        g.fillStyle = '#e07a5f'; g.beginPath(); g.roundRect(-8, -4, 16, 8, 2); g.fill();
        if (act === 'build') { g.fillStyle = '#f2cc8f'; g.beginPath(); g.roundRect(-5, -11, 10, 7, 2); g.fill(); }
        break;
      case 'chat':
        g.fillStyle = css('--brand-lavender'); g.beginPath(); g.ellipse(0, -1, 8, 6, 0, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.moveTo(-3, 4); g.lineTo(-6, 9); g.lineTo(1, 5); g.fill();
        break;
      case 'think':
        // "…" while it comes up with an answer
        for (let i = 0; i < 3; i++) { g.fillStyle = css('--ink'); g.globalAlpha = 0.35 + 0.65 * Math.max(0, Math.sin(t * 7 - i * 0.9)); g.beginPath(); g.arc((i - 1) * 6, 0, 2.4, 0, Math.PI * 2); g.fill(); }
        g.globalAlpha = 1;
        break;
      case 'rest': g.fillStyle = css('--ink'); g.font = '800 12px sans-serif'; g.textAlign = 'center'; g.fillText('z', 0, 5); break;
      case 'dance': g.fillStyle = css('--brand-pink'); g.font = '800 14px sans-serif'; g.textAlign = 'center'; g.fillText('♪', 0, 5); break;
      case 'mischief': g.fillStyle = css('--brand-ochre'); g.font = '800 14px sans-serif'; g.textAlign = 'center'; g.fillText('!', 0, 5); break;
      default: g.fillStyle = css('--brand-mint'); g.beginPath(); g.arc(0, 0, 4, 0, Math.PI * 2); g.fill();
    }
    g.restore();
  }

  /** Floating "z Z z" above a sleeping creature. */
  zzz(p: V2, t: number) {
    const g = this.g;
    g.save();
    g.font = '800 22px Inter, "Segoe UI", system-ui, sans-serif';
    g.textAlign = 'center';
    for (let i = 0; i < 3; i++) {
      const ph = (t * 0.6 + i / 3) % 1;
      g.globalAlpha = Math.sin(ph * Math.PI) * 0.9;
      g.fillStyle = css('--canvas'); g.strokeStyle = css('--ink'); g.lineWidth = 4;
      const x = p.x + 14 + ph * 26 + Math.sin(ph * 6) * 4, y = p.y - ph * 50;
      const s = 0.7 + ph * 0.6;
      g.save(); g.translate(x, y); g.scale(s, s);
      g.strokeText('z', 0, 0); g.fillText('z', 0, 0);
      g.restore();
    }
    g.restore();
  }

  flash(alpha: number) {
    if (alpha <= 0) return;
    this.g.fillStyle = `rgba(255,250,240,${alpha})`;
    this.g.fillRect(0, 0, this.w, this.h);
  }
}
