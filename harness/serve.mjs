// Starts Vite on its own port for the harness (the user's dev server is left alone).
import { spawn } from 'node:child_process';
export async function serve(port = 5186) {
  const url = `http://127.0.0.1:${port}/`;
  const p = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort'], { stdio: 'ignore', env: { ...process.env, HARNESS: '1' } });
  for (let i = 0; i < 80; i++) { await new Promise((r) => setTimeout(r, 250)); try { if ((await fetch(url)).ok) return { url, close: () => p.kill() }; } catch { /* starting */ } }
  p.kill(); throw new Error('vite did not start');
}
