// Downloads the local speech-to-text model (Whisper, via transformers.js) into public/models.
//   npm run fetch-voice           → whisper-base  (~73 MB, good English, ok Persian)
//   npm run fetch-voice -- small  → whisper-small (~240 MB, much better Persian)
// After this, talking to the creatures works fully offline.
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

const size = process.argv.includes('small') ? 'small' : 'base';
const repo = `onnx-community/whisper-${size}`;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dst = join(root, 'public', 'models', `whisper-${size}`);
const files = [
  'config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json',
  'special_tokens_map.json', 'added_tokens.json', 'normalizer.json',
  'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx',
];
for (const f of files) {
  const out = join(dst, f);
  if (existsSync(out)) { console.log('have', f); continue; }
  const res = await fetch(`https://huggingface.co/${repo}/resolve/main/${f}`);
  if (!res.ok) { console.log('skip', f, res.status); continue; }
  mkdirSync(dirname(out), { recursive: true });
  await finished(Readable.fromWeb(res.body).pipe(createWriteStream(out)));
  console.log('got ', f);
}
console.log(`[puffkin] whisper-${size} ready in public/models`);

// Persian neural voices (Piper, ~63 MB each): the creatures answer in clear Persian
for (const VOICE of ['fa_IR-gyro-medium', 'fa_IR-amir-medium', 'fa_IR-ganji-medium']) {
const [lang, rest] = VOICE.split('-');
const vdir = `${lang.split('_')[0]}/${lang}/${rest}/${VOICE.split('-')[2]}`;
for (const ext of ['.onnx.json', '.onnx']) {
  const out = join(root, 'public', 'models', 'piper', VOICE + ext);
  if (existsSync(out)) { console.log('have', VOICE + ext); continue; }
  const res = await fetch(`https://huggingface.co/rhasspy/piper-voices/resolve/main/${vdir}/${VOICE}${ext}`);
  if (!res.ok) { console.log('skip', VOICE + ext, res.status); continue; }
  mkdirSync(dirname(out), { recursive: true });
  await finished(Readable.fromWeb(res.body).pipe(createWriteStream(out)));
  console.log('got ', VOICE + ext);
}
}
console.log('[puffkin] Persian voices ready in public/models/piper');
