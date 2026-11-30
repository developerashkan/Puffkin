import { clamp, smoothstep } from '../util/math';

/**
 * Detects blowing into the microphone (vs. talking, music, room noise).
 * Blowing gives loud, broadband, low-frequency-heavy noise; speech is harmonic (peaky spectrum).
 * Pure: feed it the analyser's dB spectrum and the frame RMS.
 */
export interface BlowFeatures { rmsDb: number; flatness: number; lowRatio: number }

export function spectralFeatures(specDb: Float32Array, sampleRate: number, rmsDb: number): BlowFeatures {
  const binHz = sampleRate / 2 / specDb.length;
  const bin = (hz: number) => Math.max(1, Math.min(specDb.length - 1, Math.round(hz / binHz)));
  const f0 = bin(60), f1 = bin(1800), lowEnd = bin(450), hiEnd = bin(5000);
  let logSum = 0, linSum = 0, count = 0;
  for (let i = f0; i <= f1; i++) {
    const p = Math.pow(10, Math.max(-140, specDb[i]) / 10);
    logSum += Math.log(p + 1e-20); linSum += p; count++;
  }
  const flatness = count ? Math.exp(logSum / count) / (linSum / count + 1e-20) : 0;
  let low = 0, all = 0;
  for (let i = 1; i <= hiEnd; i++) {
    const p = Math.pow(10, Math.max(-140, specDb[i]) / 10);
    all += p; if (i <= lowEnd) low += p;
  }
  return { rmsDb, flatness, lowRatio: all > 0 ? low / all : 0 };
}

export class BlowDetector {
  floorDb = -60;
  strength = 0;
  raw = 0;

  update(f: BlowFeatures, dt: number): number {
    // adaptive noise floor: drops fast, rises slowly
    if (f.rmsDb < this.floorDb) this.floorDb = f.rmsDb;
    else this.floorDb += 0.8 * dt;
    this.floorDb = clamp(this.floorDb, -95, -38);
    // a gentle puff counts: no need to blow hard
    const loud = smoothstep(this.floorDb + 9, this.floorDb + 24, f.rmsDb);
    const noisy = smoothstep(0.14, 0.38, f.flatness);
    const low = smoothstep(0.35, 0.75, f.lowRatio);
    this.raw = loud * Math.max(noisy, low * 0.85);
    const rate = this.raw > this.strength ? 14 : 5;
    this.strength += (this.raw - this.strength) * (1 - Math.exp(-rate * dt));
    return this.strength;
  }
}

export function rmsDbOf(td: Float32Array): number {
  let s = 0;
  for (let i = 0; i < td.length; i++) s += td[i] * td[i];
  return 10 * Math.log10(s / td.length + 1e-12);
}
