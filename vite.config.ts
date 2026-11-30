import { defineConfig } from 'vite';

// Relative base so the build works from any folder or GitHub Pages sub-path.
export default defineConfig({
  base: './',
  // no SPA fallback: a missing optional model file must 404 (not return index.html with 200)
  appType: 'mpa',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  server: { host: '127.0.0.1' },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
