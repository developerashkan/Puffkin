// Copies the MediaPipe WASM runtime next to the app so it is served locally (no CDN, works offline).
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const dst = join(root, 'public', 'wasm');
if (!existsSync(src)) {
  console.warn('[puffkin] @mediapipe/tasks-vision not installed yet; skipping wasm copy');
} else {
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, { recursive: true });
  console.log('[puffkin] MediaPipe wasm copied to public/wasm');
}
