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
  // The language check and the transcription both need the encoder over the same audio: remember
  // its last result so the (expensive) encoder runs once per utterance, not twice.
  const enc = model.sessions?.model;
  if (enc?.run) {
    const run0 = enc.run.bind(enc);
    let cache: { key: unknown; out: unknown } | null = null;
    enc.run = async (feeds: Any, ...rest: Any[]) => {
      const f = feeds?.input_features;
      const key = f?.cpuData ?? f?.data ?? f;
      if (cache && key && cache.key === key) return cache.out;
      const out = await run0(feeds, ...rest);
      cache = { key, out };
      return out;
    };
  }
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
      let language = m.language === 'auto' ? m.fallback : m.language;
      if (m.language === 'auto') {
        // Whisper's own language guess, limited to the two we care about: one decoder step after
        // <|startoftranscript|>, compare the <|fa|> and <|en|> logits.
        try {
          const T = await import('@huggingface/transformers');
          const gc = model.generation_config;
          const sot = BigInt(gc.decoder_start_token_id);
          const dec = new T.Tensor('int64', BigInt64Array.from([sot]), [1, 1]);
          const o = await model({ ...inputs, decoder_input_ids: dec });
          const lg = o.logits.data as Float32Array;
          const V = o.logits.dims[o.logits.dims.length - 1];
          const at = (tok: string) => lg[(lg.length / V - 1) * V + gc.lang_to_id[tok]];
          language = at('<|fa|>') > at('<|en|>') ? 'persian' : 'english';
        } catch { /* keep the fallback */ }
      }
      const out = await model.generate({ ...inputs, max_new_tokens: 64, language, task: 'transcribe' });
      const text = String(tokenizer.batch_decode(out, { skip_special_tokens: true })[0] ?? '').trim();
      post({ id: m.id, text, lang: language === 'persian' ? 'fa' : 'en' });
    }
  } catch (err) {
    post({ id: m.id, error: String((err as Error)?.message ?? err) });
  }
};
