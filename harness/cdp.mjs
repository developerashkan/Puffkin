// Minimal Chrome driver over the DevTools protocol (no dependencies). Always a fresh temp profile.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const CANDIDATES = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
export async function launch(extra = []) {
  const bin = CANDIDATES.find((p) => existsSync(p));
  if (!bin) throw new Error('Chrome not found: set CHROME=/path/to/chrome');
  const dir = mkdtempSync(join(tmpdir(), 'puffkin-'));
  const port = 9400 + Math.floor(Math.random() * 400);
  const p = spawn(bin, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--enable-unsafe-swiftshader', '--window-size=1280,720', ...extra, 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 80 && !target; i++) { await new Promise((r) => setTimeout(r, 250)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { /* starting */ } }
  if (!target) throw new Error('Chrome did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, f) => { ws.onopen = r; ws.onerror = f; });
  let id = 0; const pend = new Map(); const logs = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { const q = pend.get(m.id); pend.delete(m.id); m.error ? q.f(new Error(m.error.message)) : q.r(m.result); } else if (m.method === 'Runtime.exceptionThrown') logs.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
  const send = (method, params = {}) => new Promise((r, f) => { pend.set(++id, { r, f }); ws.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable'); await send('Page.enable');
  const evaluate = async (expression, timeout = 1200000) => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true, timeout });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const goto = async (url) => { await send('Page.navigate', { url }); for (let i = 0; i < 200; i++) { await new Promise((r) => setTimeout(r, 150)); try { if (await evaluate('return document.readyState') === 'complete') break; } catch { /* navigating */ } } };
  const close = async () => { try { await Promise.race([send('Browser.close'), new Promise((r) => setTimeout(r, 3000))]); } catch { /* gone */ }
    try { ws.close(); } catch { /* closed */ } p.kill(); await new Promise((r) => setTimeout(r, 800)); try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked */ } };
  return { send, evaluate, goto, close, logs };
}
