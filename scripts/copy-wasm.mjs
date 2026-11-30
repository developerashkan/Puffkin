// Copies the WASM runtimes next to the app so they are served locally (no CDN, works offline):
// MediaPipe tasks-vision → public/wasm, ONNX Runtime Web (depth model) → public/ort.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mp = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
if (existsSync(mp)) {
  mkdirSync(join(root, 'public', 'wasm'), { recursive: true });
  cpSync(mp, join(root, 'public', 'wasm'), { recursive: true });
  console.log('[puffkin] MediaPipe wasm copied to public/wasm');
}
const ortDirs = [
  join(root, 'node_modules', 'onnxruntime-web', 'dist'),
  join(root, 'node_modules', '@huggingface', 'transformers', 'node_modules', 'onnxruntime-web', 'dist'),
];
const ort = ortDirs.find((d) => existsSync(d));
if (ort) {
  const dst = join(root, 'public', 'ort');
  mkdirSync(dst, { recursive: true });
  for (const f of readdirSync(ort)) if (/^ort-wasm-simd-threaded(\.[a-z]+)?\.(wasm|mjs)$/.test(f)) copyFileSync(join(ort, f), join(dst, f));
  console.log('[puffkin] ONNX Runtime wasm copied to public/ort');
}
