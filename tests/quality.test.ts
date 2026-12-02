import { describe, expect, it } from 'vitest';
import { identityOf } from '../src/creature/identity';
import { inflate } from '../src/creature/inflate';
import { carveHoles, type BinMask } from '../src/creature/contour';
import { outlineShape, pullPushFill, rasterHands, rasterLoops } from '../src/vision/buildCore';
import { CAST, rankVoices } from '../src/voice/tts';
import { inLanguage, splitSentences, tidy } from '../src/voice/llm';
import { footAt, legIK } from '../src/mini/gait';

const rect = (w: number, h: number) => [{ x: -w / 2, y: -h / 2 }, { x: w / 2, y: -h / 2 }, { x: w / 2, y: h / 2 }, { x: -w / 2, y: h / 2 }];
const resampled = (pts: { x: number; y: number }[], n: number) => {
  const out: { x: number; y: number }[] = [];
  const per = n / pts.length;
  pts.forEach((a, i) => { const b = pts[(i + 1) % pts.length]; for (let k = 0; k < per; k++) out.push({ x: a.x + ((b.x - a.x) * k) / per, y: a.y + ((b.y - a.y) * k) / per }); });
  return out;
};
const circle = (r: number, n = 120) => Array.from({ length: n }, (_, i) => ({ x: Math.cos((i / n) * Math.PI * 2) * r, y: Math.sin((i / n) * Math.PI * 2) * r }));

describe('identity', () => {
  it('maps classifier labels to the right kind of creature', () => {
    expect(identityOf('coffee mug').kind).toBe('mug');
    expect(identityOf('coffee mug').shape).toBe('cylinder');
    expect(identityOf('wristwatch').kind).toBe('watch');
    expect(identityOf('alarm clock').shape).toBe('disc');
    expect(identityOf('cellular telephone').kind).toBe('phone');
    expect(identityOf('cellular telephone').shape).toBe('slab');
    expect(identityOf('book jacket').kind).toBe('book');
    expect(identityOf('pot plant').kind).toBe('plant');
    expect(identityOf('apple').kind).toBe('fruit');
    expect(identityOf('duck toy').kind).toBe('toy');
    expect(identityOf('hatchet').kind).toBe('generic');
  });
  it('says what a thing is, never who it is', () => {
    for (const l of ['coffee mug', 'wristwatch', 'cellular telephone', 'xyz']) expect(Object.keys(identityOf(l)).some((k) => /persona|name|voice|character/i.test(k))).toBe(false);
    expect(identityOf('coffee mug').nounFa).toBe('ماگ');
  });
});

describe('shape priors', () => {
  const uv = () => [0, 0] as [number, number];
  it('a mug is a cylinder: as deep as it is half-wide, round across', () => {
    const r = inflate(resampled(rect(1, 1.2), 120), { uvOf: uv, shape: 'cylinder' });
    expect(r.maxHeight / 0.5).toBeGreaterThan(0.85);
    // halfway out from the centre line, a circle is at sqrt(1 - 0.25) ≈ 0.87 of its depth
    expect(r.heightAt(0.25, 0) / r.heightAt(0, 0)).toBeGreaterThan(0.75);
    expect(r.heightAt(0.25, 0) / r.heightAt(0, 0)).toBeLessThan(0.95);
  });
  it('a phone is a thin slab with a flat face', () => {
    const r = inflate(resampled(rect(0.7, 1.4), 140), { uvOf: uv, shape: 'slab' });
    expect(r.maxHeight).toBeLessThan(0.35 * 0.7);
    expect(r.heightAt(0.15, 0.3) / r.maxHeight).toBeGreaterThan(0.97);
  });
  it('the balloon default stays plump', () => {
    const r = inflate(circle(0.6), { uvOf: uv });
    expect(r.maxHeight).toBeGreaterThan(0.4);
  });
});

describe('outline says what it is', () => {
  it('upright rectangle → phone; wide rectangle → book; circle → round', () => {
    expect(outlineShape(resampled(rect(70, 150), 120), []).hint).toBe('cellular telephone');
    expect(outlineShape(resampled(rect(200, 60), 120), []).hint).toBe('book jacket');
    expect(outlineShape(circle(50), []).shape).toBe('round');
  });
  it('a side hole (handle) → mug', () => {
    const body = resampled(rect(100, 110), 120).map((p) => ({ x: p.x, y: p.y }));
    const hole = circle(12, 40).map((p) => ({ x: p.x + 38, y: p.y }));
    expect(outlineShape(body, [hole]).hint).toBe('coffee mug');
  });
});

describe('clean texture', () => {
  it('rasterises loops with holes', () => {
    const m = rasterLoops([resampled(rect(20, 20), 40).map((p) => ({ x: p.x + 10, y: p.y + 10 })), circle(4, 30).map((p) => ({ x: p.x + 10, y: p.y + 10 }))], 0, 0, 20, 20);
    expect(m[10 * 20 + 10]).toBe(0); // hole
    expect(m[2 * 20 + 2]).toBe(1);
  });
  it('removes a finger from the surface and fills it with the object around it', () => {
    const w = 60, h = 60;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) { data[i * 4] = 40; data[i * 4 + 1] = 120; data[i * 4 + 2] = 200; data[i * 4 + 3] = 255; }
    // a skin-coloured finger across the middle
    for (let y = 26; y < 34; y++) for (let x = 10; x < 50; x++) { const i = y * w + x; data[i * 4] = 224; data[i * 4 + 1] = 172; data[i * 4 + 2] = 138; }
    const lm = Array.from({ length: 21 }, (_, k) => ({ x: (k < 5 ? 5 : k < 9 ? 10 + (k - 5) * 13 : 8) / w, y: (k === 9 ? 15 : 30) / h }));
    const hm = rasterHands([{ lm }], w, h, 0, 0, w, h);
    const trusted = new Uint8Array(w * h).map((_, i) => (hm[i] ? 0 : 1));
    pullPushFill(data, w, h, trusted);
    const i = 30 * w + 30;
    expect(Math.abs(data[i * 4] - 40)).toBeLessThan(12);
    expect(Math.abs(data[i * 4 + 2] - 200)).toBeLessThan(12);
  });
  it('never carves shading on the object itself into a hole', () => {
    const w = 80, h = 80;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const m: BinMask = { w, h, data: new Uint8Array(w * h) };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, inside = Math.hypot(x - 40, y - 40) < 30;
      m.data[i] = inside ? 1 : 0;
      // background: dark reddish-brown table; object: red apple with a dark-red shaded patch
      const shade = inside && Math.hypot(x - 48, y - 40) < 7;
      const c = !inside ? [95, 30, 30] : shade ? [100, 22, 28] : [190, 40, 45];
      rgba.set([...c, 255], i * 4);
    }
    const out = carveHoles(m, rgba);
    let removed = 0; for (let i = 0; i < w * h; i++) if (m.data[i] && !out.data[i]) removed++;
    expect(removed).toBe(0);
  });
  it('still recovers a real handle opening', () => {
    const w = 80, h = 80;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const m: BinMask = { w, h, data: new Uint8Array(w * h) };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, inside = Math.abs(x - 40) < 30 && Math.abs(y - 40) < 30;
      m.data[i] = inside ? 1 : 0;
      const hole = inside && Math.hypot(x - 58, y - 40) < 6;
      const c = !inside || hole ? [165, 112, 70] : [40, 120, 140]; // wood through a blue mug's handle
      rgba.set([...c, 255], i * 4);
    }
    const out = carveHoles(m, rgba);
    expect(out.data[40 * w + 58]).toBe(0);
  });
});

describe('voices', () => {
  it('never picks a singing macOS novelty voice', () => {
    const list = ['Bells', 'Cellos', 'Good News', 'Pipe Organ', 'Samantha', 'Bubbles', 'Zarvox', 'Daniel'].map((name) => ({ name, lang: 'en-US', localService: true }));
    const r = rankVoices(list, 'en').map((v) => v.name);
    expect(r[0]).toBe('Samantha');
    expect(r).not.toContain('Bells');
    expect(r).not.toContain('Good News');
  });
});

describe('language', () => {
  it('Persian mode accepts only Persian', () => {
    expect(inLanguage('سلام! حالت چطوره؟', 'fa')).toBe(true);
    expect(inLanguage('Hello there my friend', 'fa')).toBe(false);
    expect(inLanguage('خب let me tell you something about coffee', 'fa')).toBe(false);
    expect(inLanguage('سلام 你好', 'fa')).toBe(false);
    expect(inLanguage('گوشی‌ام Wi-Fi ندارد، خیلی بد است واقعا', 'fa')).toBe(true);
  });
  it('speaks only what should be spoken', () => {
    expect(tidy('<think>hmm</think>*می‌خندد* سلام! 😀')).toBe('سلام!');
    expect(splitSentences('سلام! خوبی؟ من خوبم.')).toEqual(['سلام!', 'خوبی؟', 'من خوبم.']);
  });
});

describe('voice cast', () => {
  it('no two voices share speaker and size, and the pace is normal', () => {
    expect(new Set(CAST.map((c) => `${c.fa}${c.size}`)).size).toBe(CAST.length);
    for (const c of CAST) { expect(c.pace).toBeGreaterThanOrEqual(0.9); expect(c.pace).toBeLessThanOrEqual(1.05); }
  });
});

describe('walking', () => {
  it('a planted foot moves back exactly as the body moves forward', () => {
    const D = 0.5;
    for (let p = 0.02; p < 0.55; p += 0.05) expect(footAt(p, D, 0.05).z - footAt(p + 0.02, D, 0.05).z).toBeCloseTo(0.02 * D, 6);
  });
  it('leg IK puts the ankle where asked', () => {
    const { hip, knee } = legIK(0.1, 0.3, 0.18, 0.175);
    const z = 0.18 * Math.sin(hip) + 0.175 * Math.sin(hip - knee), h = 0.18 * Math.cos(hip) + 0.175 * Math.cos(hip - knee);
    expect(z).toBeCloseTo(0.1, 5); expect(h).toBeCloseTo(0.3, 5);
  });
});
