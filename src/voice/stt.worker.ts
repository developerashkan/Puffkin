/// <reference lib="webworker" />
/**
 * Speech-to-text with Whisper (transformers.js, WASM) — local model files from public/models,
 * fetched once with `npm run fetch-voice`. Runs in its own worker so tracking never waits on it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
let ready: Promise<{ model: Any; processor: Any; tokenizer: Any }> | null = null;

async function load(base: string, name: string) {
  const T = await import('@huggingface/transformers');
  T.env.allowRemoteModels = false;
  T.env.allowLocalModels = true;
  // a root-relative path: transformers.js only checks local files for non-http paths
      T.env.localModelPath = `${new URL(base).pathname}models/`;
  T.env.useBrowserCache = false;
  const wasm = (T.env.backends.onnx as Any).wasm;
  if (wasm) { wasm.wasmPaths = `${base}ort/`; wasm.proxy = false; }
  const [processor, tokenizer, model] = await Promise.all([
    T.AutoProcessor.from_pretrained(name),
    T.AutoTokenizer.from_pretrained(name),
    T.WhisperForConditionalGeneration.from_pretrained(name, { device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' } } as Any),
  ]);
  return { model, processor, tokenizer };
}

const post = (m: unknown) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      ready ??= (async () => {
        // prefer the better model if it was fetched
        for (const name of ['whisper-small', 'whisper-base']) {
          const ok = await fetch(`${m.base}models/${name}/config.json`, { method: 'HEAD' }).then((r) => r.ok).catch(() => false);
          if (ok) return load(m.base, name);
        }
        throw new Error('no whisper model: run `npm run fetch-voice`');
      })();
      await ready;
      post({ id: m.id, ok: true });
    } else if (m.type === 'transcribe') {
      if (!ready) throw new Error('not initialised');
      const { model, processor, tokenizer } = await ready;
      const inputs = await processor(m.audio as Float32Array);
      const out = await model.generate({ ...inputs, max_new_tokens: 64, language: m.language, task: 'transcribe' });
      const text = String(tokenizer.batch_decode(out, { skip_special_tokens: true })[0] ?? '').trim();
      post({ id: m.id, text });
    }
  } catch (err) {
    post({ id: m.id, error: String((err as Error)?.message ?? err) });
  }
};
