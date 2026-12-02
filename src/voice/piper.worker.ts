/// <reference lib="webworker" />
/**
 * Neural text-to-speech, fully local: Piper (VITS) voices run with ONNX Runtime Web, text →
 * phonemes with espeak-ng compiled to WASM (piper_phonemize). Used for Persian (macOS has no
 * Persian system voice) so the creatures speak clearly instead of babbling.
 */
import * as ort from 'onnxruntime-web';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
interface VoiceCfg { espeak: { voice: string }; audio: { sample_rate: number }; inference: { noise_scale: number; length_scale: number; noise_w: number }; num_speakers?: number }

let ready: Promise<void> | null = null;
interface Loaded { session: ort.InferenceSession; cfg: VoiceCfg }
const voices = new Map<string, Promise<Loaded>>();
let factory: ((m: Any) => Promise<Any>) | null = null;
let mod: Any = null;
let onPrint: ((s: string) => void) | null = null;
let base = '';

async function newModule() {
  onPrint = null;
  mod = await factory!({
    print: (s: string) => onPrint?.(s),
    printErr: () => {},
    locateFile: (u: string) => `${base}piper/${u.split('/').pop()}`,
  });
}

async function loadVoice(name: string): Promise<Loaded> {
  const [cfg, model] = await Promise.all([
    fetch(`${base}models/piper/${name}.onnx.json`).then((r) => { if (!r.ok) throw new Error(`voice ${name} missing`); return r.json() as Promise<VoiceCfg>; }),
    fetch(`${base}models/piper/${name}.onnx`).then((r) => { if (!r.ok) throw new Error(`voice ${name} missing`); return r.arrayBuffer(); }),
  ]);
  return { cfg, session: await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }) };
}
const voice = (name: string) => { let v = voices.get(name); if (!v) { v = loadVoice(name); voices.set(name, v); } return v; };

async function load(b: string) {
  base = b;
  ort.env.wasm.wasmPaths = `${b}ort/`;
  ort.env.wasm.numThreads = (self as Any).crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
  ort.env.wasm.proxy = false;
  const src = await (await fetch(`${b}piper/piper_phonemize.js`)).text();
  // the emscripten build is a classic script: evaluate it and take its factory
  factory = new Function('module', 'exports', 'define', `${src}\n;return createPiperPhonemize;`)(undefined, undefined, undefined);
  await newModule();
}

function phonemize(text: string): Promise<number[]> {
  return new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('phonemizer timeout')), 4000);
    onPrint = (s) => { clearTimeout(to); onPrint = null; try { res(JSON.parse(s).phoneme_ids); } catch (e) { rej(e); } };
    try {
      mod.callMain(['-l', 'fa', '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
    } catch (e) { clearTimeout(to); rej(e); }
  });
}

/** Persian text as LLMs write it → what espeak reads well. */
export function normalizeFa(s: string) {
  return s.replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[ًٌٍَُِّْ]/g, '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[«»"“”]/g, '').replace(/\s+/g, ' ').trim();
}

async function synth(text: string, name: string, length: number): Promise<{ pcm: Float32Array; rate: number; phonemes: number }> {
  const { session, cfg } = await voice(name);
  let ids: number[];
  try { ids = await phonemize(text); } catch { await newModule(); ids = await phonemize(text); }
  const inf = cfg.inference;
  const feeds: Record<string, ort.Tensor> = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map((i) => BigInt(i))), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    // the voice's own liveliness (flattening it is what makes a voice sound robotic)
    scales: new ort.Tensor('float32', Float32Array.from([Math.max(0.6, inf.noise_scale), inf.length_scale * length, Math.max(0.7, inf.noise_w)]), [3]),
  };
  if ((cfg.num_speakers ?? 1) > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const out = await session.run(feeds);
  const pcm = new Float32Array((out.output ?? Object.values(out)[0]).data as Float32Array);
  // trim the silent tails so replies start at once
  let a = 0, b = pcm.length - 1;
  while (a < b && Math.abs(pcm[a]) < 0.01) a++;
  while (b > a && Math.abs(pcm[b]) < 0.01) b--;
  const r = cfg.audio.sample_rate;
  return { pcm: pcm.slice(Math.max(0, a - r * 0.02), Math.min(pcm.length, b + r * 0.06)), rate: r, phonemes: ids.length };
}

const post = (m: unknown, t: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, t);

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      ready ??= load(m.base);
      await ready;
      // warm up: the first run compiles kernels; a voice that isn't on disk is simply left out
      const have: string[] = [];
      for (const v of m.voices as string[]) { try { await synth('سلام', v, 1); have.push(v); } catch { voices.delete(v); } if (have.length === 1 && have[0] === v) post({ first: true, voice: v }); else if (have.includes(v)) post({ more: true, voice: v }); }
      if (!have.length) throw new Error('no Persian voice: run npm run fetch-voice');
      post({ id: m.id, ok: true, threads: ort.env.wasm.numThreads });
    } else if (m.type === 'speak') {
      if (!ready) throw new Error('not initialised');
      await ready;
      const t0 = performance.now();
      const { pcm, rate } = await synth(normalizeFa(m.text), m.voice, m.length ?? 1);
      post({ id: m.id, pcm, rate, ms: performance.now() - t0 }, [pcm.buffer]);
    }
  } catch (err) {
    post({ id: m.id, error: String((err as Error)?.message ?? err) });
  }
};
