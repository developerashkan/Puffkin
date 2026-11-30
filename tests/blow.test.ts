import { describe, expect, it } from 'vitest';
import { BlowDetector, spectralFeatures } from '../src/audio/blow';

const SR = 48000, BINS = 1024;
const binHz = SR / 2 / BINS;

function spectrum(fn: (hz: number) => number) {
  const s = new Float32Array(BINS);
  for (let i = 0; i < BINS; i++) s[i] = fn(i * binHz);
  return s;
}
// wind noise: broadband, rolling off above ~400 Hz
const blowSpec = spectrum((hz) => -35 - 12 * Math.log2(Math.max(1, hz / 300)) + (Math.random() - 0.5) * 4);
// voiced speech: harmonics of 140 Hz, deep valleys between them
const speechSpec = spectrum((hz) => {
  const k = hz / 140, near = Math.abs(k - Math.round(k)) < 0.06 && hz < 4000;
  return near ? -30 - hz / 400 : -95;
});
const quietSpec = spectrum(() => -100 + (Math.random() - 0.5) * 4);

function run(spec: Float32Array, rmsDb: number, seconds = 0.6) {
  const d = new BlowDetector();
  // settle the noise floor on silence first
  for (let i = 0; i < 60; i++) d.update(spectralFeatures(quietSpec, SR, -70), 1 / 60);
  for (let i = 0; i < seconds * 60; i++) d.update(spectralFeatures(spec, SR, rmsDb), 1 / 60);
  return d.strength;
}

describe('blow detector', () => {
  it('fires on loud broadband low-frequency noise', () => {
    expect(run(blowSpec, -22)).toBeGreaterThan(0.7);
  });
  it('ignores talking', () => {
    expect(run(speechSpec, -25)).toBeLessThan(0.25);
  });
  it('ignores quiet rooms', () => {
    expect(run(quietSpec, -68)).toBeLessThan(0.05);
  });
  it('releases after the blow stops', () => {
    const d = new BlowDetector();
    for (let i = 0; i < 60; i++) d.update(spectralFeatures(quietSpec, SR, -70), 1 / 60);
    for (let i = 0; i < 30; i++) d.update(spectralFeatures(blowSpec, SR, -22), 1 / 60);
    for (let i = 0; i < 60; i++) d.update(spectralFeatures(quietSpec, SR, -70), 1 / 60);
    expect(d.strength).toBeLessThan(0.05);
  });
});
