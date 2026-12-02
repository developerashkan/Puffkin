// node harness/avatar.mjs [label] — contact sheet + fixed-limit checks of the 3D mini-you.
import { launch } from './cdp.mjs';
import { serve } from './serve.mjs';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { judge } from './judge.mjs';
mkdirSync('harness/out', { recursive: true });
const label = process.argv[2] ?? 'avatar';
const s = await serve(5187); const b = await launch();
try {
  await b.goto(s.url);
  const r = await b.evaluate(`const m = await import('/tests/e2e/avatar.ts'); return await m.run();`);
  if (r.error) throw new Error(r.error);
  writeFileSync(`harness/out/${label}.png`, Buffer.from(r.png.split(',')[1], 'base64'));
  console.log(JSON.stringify(r.M.scan));
  process.exitCode = judge('avatar', r.M, JSON.parse(readFileSync('harness/limits.json')).avatar) ? 0 : 1;
  if (b.logs.length) console.log('page errors', b.logs.slice(0, 2));
} finally { await b.close(); s.close(); }
