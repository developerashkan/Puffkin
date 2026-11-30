import { BlowDetector, rmsDbOf, spectralFeatures } from './blow';

/** Microphone → blow strength 0..1. Browser noise suppression is disabled: it would erase the breath. */
export class BlowMic {
  private analyser?: AnalyserNode;
  private spec?: Float32Array<ArrayBuffer>;
  private td?: Float32Array<ArrayBuffer>;
  private det = new BlowDetector();
  private stream?: MediaStream;
  /** The raw mic node (push-to-talk records from it too). */
  source?: MediaStreamAudioSourceNode;
  enabled = false;
  /** Strength from keyboard / on-screen button / simulation; combined with the mic. */
  manual = 0;

  async start(ctx: AudioContext): Promise<boolean> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      const src = ctx.createMediaStreamSource(this.stream);
      this.source = src;
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.2;
      src.connect(this.analyser);
      this.spec = new Float32Array(this.analyser.frequencyBinCount);
      this.td = new Float32Array(this.analyser.fftSize);
      this.enabled = true;
      return true;
    } catch (e) {
      console.warn('[puffkin] microphone unavailable', e);
      return false;
    }
  }

  get micStrength() { return this.det.strength; }

  update(dt: number): number {
    if (this.enabled && this.analyser && this.spec && this.td) {
      this.analyser.getFloatFrequencyData(this.spec);
      this.analyser.getFloatTimeDomainData(this.td);
      const f = spectralFeatures(this.spec, this.analyser.context.sampleRate, rmsDbOf(this.td));
      this.det.update(f, dt);
    }
    return Math.max(this.det.strength, this.manual);
  }
}
