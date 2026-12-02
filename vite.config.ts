import { defineConfig } from 'vite';

const ISOLATE = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' };

// Relative base so the build works from any folder or GitHub Pages sub-path.
export default defineConfig({
  base: './',
  // no SPA fallback: a missing optional model file must 404 (not return index.html with 200)
  appType: 'mpa',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  // cross-origin isolation lets the speech models run multi-threaded (several times faster);
  // "credentialless" keeps cross-origin fetches (the local Ollama) working
  server: { host: '127.0.0.1', headers: ISOLATE, hmr: process.env.HARNESS ? false : undefined, watch: process.env.HARNESS ? null : undefined },
  preview: { headers: ISOLATE },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
