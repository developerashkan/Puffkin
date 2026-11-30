import { BodyWorld, LAVA, SOLID } from './bodyWorld';
import type { Viewport } from '../world/viewport';
import type { Sfx } from '../audio/sfx';
import { t as tr } from '../ui/i18n';
import { rand } from '../util/math';
import { css } from '../ui/theme';

interface P2 { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; size: number }

function defaultSkin(color: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(38, 34, 8, 48, 52, 46);
  grad.addColorStop(0, '#ffffff'); grad.addColorStop(0.25, color); grad.addColorStop(1, color);
  g.fillStyle = grad;
  g.beginPath(); g.ellipse(48, 54, 38, 36, 0, 0, Math.PI * 2); g.fill();
  return c;
}

/** Mode 2: your silhouette is the level. Rendering + glue around the pure BodyWorld. */
export class BodyMode {
  world = new BodyWorld();
  cell = 10;
  private skins: HTMLCanvasElement[] = [];
  private parts: P2[] = [];
  private banner: string | null = null;
  private bannerT = 0;
  /** Simulation override: display px → is body. */
  simBody: ((x: number, y: number) => boolean) | null = null;
  private sw = 1; private sh = 1;

  constructor(private sfx: Sfx) {}

  enter(sw: number, sh: number, skins: HTMLCanvasElement[]) {
    this.sw = sw; this.sh = sh;
    const cols = 128;
    this.cell = sw / cols;
    const rows = Math.ceil(sh / this.cell);
    this.world = new BodyWorld(cols, rows);
    this.skins = skins.length ? skins.slice(-6) : ['#ff4d8b', '#b8a4ed', '#ffb084', '#e8b94a', '#a4d4c5'].map(defaultSkin);
    this.world.skins = this.skins.length;
    this.world.buildLevel(1);
    this.parts = []; this.banner = null;
  }

  resize(sw: number, sh: number, skins: HTMLCanvasElement[]) {
    if (Math.abs(sw - this.sw) > 1 || Math.abs(sh - this.sh) > 1) this.enter(sw, sh, skins);
  }

  /** Person confidence mask (normalised to the raw frame) → body cells. */
  setPersonMask(mask: { w: number; h: number; data: Float32Array } | null, vp: Viewport) {
    const c = this.cell;
    if (this.simBody) { const f = this.simBody; this.world.setBody((x, y) => f(x * c, y * c)); return; }
    if (!mask) { this.world.clearBody(); return; }
    this.world.setBody((x, y) => {
      const r = vp.toRaw(x * c, y * c);
      if (r.x < 0 || r.x >= 1 || r.y < 0 || r.y >= 1) return false;
      const mx = Math.floor(r.x * mask.w), my = Math.floor(r.y * mask.h);
      return mask.data[my * mask.w + mx] > 0.55;
    });
  }

  update(dt: number, wind: number) {
    const w = this.world;
    if (this.banner) {
      this.bannerT -= dt;
      if (this.bannerT <= 0) {
        const won = w.saved >= Math.ceil(w.total * 0.5);
        w.buildLevel(won ? w.round + 1 : w.round);
        this.banner = null;
      }
    } else if (w.finished) {
      const won = w.saved >= Math.ceil(w.total * 0.5);
      this.banner = won ? tr('roundWin') : tr('roundRetry');
      this.bannerT = 2.6;
      if (won) this.sfx.wake();
    }
    w.step(dt, wind);
    const c = this.cell;
    for (const e of w.events) {
      if (e.type === 'saved') { this.sfx.coin(); this.burst(e.x * c, (e.y - 2) * c, ['#e8b94a', '#fffaf0', '#ff4d8b'], 26, 260); }
      else if (e.type === 'dead') { this.sfx.splat(); this.burst(e.x * c, e.y * c, ['#ff6b5a', '#ff4d8b', '#e8b94a'], 30, 320); }
      else if (e.type === 'spawn') this.sfx.chirp(0.6, 'hello');
      else if (e.type === 'land') this.sfx.step();
    }
    w.events.length = 0;
    for (const p of this.parts) { p.life -= dt; p.vy += 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
    this.parts = this.parts.filter((p) => p.life > 0);
  }

  private burst(x: number, y: number, colors: string[], n: number, sp: number) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2), s = rand(sp * 0.3, sp);
      this.parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - sp * 0.6, life: rand(0.5, 1.1), max: 1.1, color: colors[i % colors.length], size: rand(3, 7) });
    }
  }

  draw(g: CanvasRenderingContext2D, t: number) {
    const w = this.world, c = this.cell, W = w.W, H = w.H;
    // your body: translucent mint with a bright rim
    g.fillStyle = 'rgba(164,212,197,0.38)';
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (w.body[y * W + x]) g.fillRect(x * c, y * c, c + 0.5, c + 0.5);
    g.fillStyle = 'rgba(255,250,240,0.9)';
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (w.body[i] && (!w.body[i - W] || !w.body[i - 1] || !w.body[i + 1])) g.fillRect(x * c, y * c, c + 0.5, Math.max(2, c * 0.3));
    }
    // terrain
    for (let x = 0; x < W; x++) {
      let top = -1;
      for (let y = 0; y < H; y++) { const v = w.terrain[y * W + x]; if (v === SOLID) { top = y; break; } }
      if (top >= 0) {
        g.fillStyle = css('--surface-strong'); g.fillRect(x * c, top * c, c + 0.5, (H - top) * c);
        g.fillStyle = css('--brand-mint'); g.fillRect(x * c, top * c, c + 0.5, c * 1.2);
      }
    }
    // lava
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (w.terrain[y * W + x] === LAVA) {
      const k = 0.5 + 0.5 * Math.sin(t * 4 + x * 0.6 + y);
      g.fillStyle = k > 0.5 ? '#ff6b5a' : '#ff4d8b';
      g.fillRect(x * c, y * c - Math.sin(t * 3 + x * 0.4) * c * 0.4, c + 0.5, c + 1);
    }
    // door
    const d = w.door;
    g.fillStyle = css('--brand-lavender');
    g.beginPath(); g.roundRect((d.x - 2) * c, (d.y - 8) * c, 6 * c, 8 * c, [3 * c, 3 * c, 0, 0]); g.fill();
    g.fillStyle = css('--ink');
    g.beginPath(); g.roundRect((d.x - 1) * c, (d.y - 6.5) * c, 4 * c, 6.5 * c, [2 * c, 2 * c, 0, 0]); g.fill();
    // exit portal
    const e = w.exit, ex = ((e.x0 + e.x1) / 2) * c, ey = ((e.y0 + e.y1) / 2) * c;
    for (let k = 0; k < 3; k++) {
      g.strokeStyle = k === 1 ? css('--brand-pink') : css('--brand-ochre');
      g.lineWidth = c * 0.8;
      g.beginPath();
      g.ellipse(ex, ey, (e.x1 - e.x0) * c * (0.45 - k * 0.1), (e.y1 - e.y0) * c * (0.5 - k * 0.1), 0, t * (2 + k), t * (2 + k) + Math.PI * 1.4);
      g.stroke();
    }
    // critters
    for (const cr of w.critters) {
      if (cr.state === 'dead') continue;
      const alpha = cr.state === 'saved' ? Math.max(0, 1 - cr.t * 2) : 1;
      if (alpha <= 0) continue;
      const skin = this.skins[cr.skin % this.skins.length];
      const size = c * 4.4;
      const bob = cr.state === 'walk' ? Math.abs(Math.sin(cr.stepPhase)) * c * 0.5 : 0;
      const px = cr.x * c, py = cr.y * c - bob;
      g.save();
      g.globalAlpha = alpha;
      g.translate(px, py - size * 0.5 - c * 0.9);
      if (cr.state === 'saved') g.rotate(cr.t * 12);
      g.scale(cr.dir, 1);
      // legs
      g.strokeStyle = css('--ink'); g.lineWidth = Math.max(2, c * 0.28); g.lineCap = 'round';
      const sw = Math.sin(cr.stepPhase) * c * 0.6;
      g.beginPath(); g.moveTo(-c * 0.6, size * 0.35); g.lineTo(-c * 0.6 + sw, size * 0.5 + c * 0.9);
      g.moveTo(c * 0.6, size * 0.35); g.lineTo(c * 0.6 - sw, size * 0.5 + c * 0.9); g.stroke();
      g.drawImage(skin, -size / 2, -size / 2, size, size);
      // googly eyes looking where it walks
      for (const ox of [-0.16, 0.16]) {
        g.fillStyle = '#fff'; g.beginPath(); g.arc(ox * size + size * 0.06, -size * 0.12, size * 0.12, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#0a0a0a'; g.beginPath(); g.arc(ox * size + size * 0.1, -size * 0.1 + (cr.state === 'fall' ? -size * 0.04 : 0), size * 0.06, 0, Math.PI * 2); g.fill();
      }
      g.restore();
    }
    for (const p of this.parts) {
      g.globalAlpha = Math.max(0, p.life / p.max);
      g.fillStyle = p.color;
      g.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    g.globalAlpha = 1;
    // HUD pill
    const label = `${tr('round')} ${w.round}   ·   ${tr('saved')} ${w.saved}/${w.total}   ·   ${tr('lost')} ${w.lost}`;
    g.font = '600 15px Inter, "Segoe UI", Vazirmatn, Tahoma, system-ui, sans-serif';
    const tw = g.measureText(label).width + 36;
    const hx = this.sw / 2 - tw / 2, hy = 76;
    g.fillStyle = css('--canvas'); g.beginPath(); g.roundRect(hx, hy, tw, 36, 18); g.fill();
    g.fillStyle = css('--ink'); g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, this.sw / 2, hy + 18);
    if (this.banner) {
      g.font = '500 44px Inter, "Segoe UI", Vazirmatn, Tahoma, system-ui, sans-serif';
      const bw = g.measureText(this.banner).width + 80;
      g.fillStyle = css('--brand-pink'); g.beginPath(); g.roundRect(this.sw / 2 - bw / 2, this.sh * 0.36, bw, 84, 24); g.fill();
      g.fillStyle = '#ffffff'; g.fillText(this.banner, this.sw / 2, this.sh * 0.36 + 44);
    }
    g.textAlign = 'start'; g.textBaseline = 'alphabetic';
  }
}
