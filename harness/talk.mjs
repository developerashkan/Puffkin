// node harness/talk.mjs — voices (pace, liveliness, difference) and Persian mode, with fixed limits.
import { launch } from './cdp.mjs';
import { serve } from './serve.mjs';
import { judge } from './judge.mjs';
import { readFileSync } from 'node:fs';
const L = JSON.parse(readFileSync('harness/limits.json'));
const only = process.argv[2];
const s = await serve(5189); const b = await launch(['--window-size=640,420']);
let ok = true;
try {
  if (only !== 'persian') {
    await b.goto(s.url);
    if (only === 'old') { const o = await b.evaluate(`const m = await import('/tests/e2e/talk.ts'); return await m.voices(true);`); console.log('OLD', JSON.stringify(o)); }
    const v = await b.evaluate(`const m = await import('/tests/e2e/talk.ts'); return await m.voices();`);
    console.table(v.rows); console.log('closest pair', v.pair, v.error ?? '');
    ok = judge('voice', v.M ?? {}, L.voice) && ok;
  }
  if (only !== 'voices' && only !== 'old') {
    await b.goto(s.url + '?demo');
    const p = await b.evaluate(`const m = await import('/tests/e2e/talk.ts'); return await m.persian();`);
    console.log(p.spoken, p.answerMs + ' ms', p.err); console.log(p.sys);
    ok = judge('persian', p.M, L.persian) && ok;
  }
  if (b.logs.length) { console.log('page errors', b.logs.slice(0, 3)); ok = false; }
} finally { await b.close(); s.close(); }
process.exitCode = ok ? 0 : 1;
