// node harness/sheet.mjs [label] — contact sheet of every demo object: photo, cut-out, body from 5 sides.
import { launch } from './cdp.mjs';
import { serve } from './serve.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
mkdirSync('harness/out', { recursive: true });
const label = process.argv[2] ?? 'sheet';
const kinds = (process.argv[3] ?? 'mug,phone,watch,duck,apple,books,plant').split(',');
const s = await serve(); const b = await launch();
try {
  await b.goto(s.url + '?demo');
  const r = await b.evaluate(`const m = await import('/tests/e2e/turntable.ts'); return await m.sheet(${JSON.stringify(kinds)});`);
  writeFileSync(`harness/out/${label}.png`, Buffer.from(r.png.split(',')[1], 'base64'));
  console.log(JSON.stringify(r.info, null, 1));
} finally { await b.close(); s.close(); }
