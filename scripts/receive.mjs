// Tiny local receiver for tests/e2e/clipLabels.ts: writes the posted label embeddings to
// public/models/mobileclip_s0/labels.json, then exits. Listens on 127.0.0.1 only.
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'models', 'mobileclip_s0', 'labels.json');
const srv = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') { res.end(); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    JSON.parse(body);
    writeFileSync(out, body);
    res.end('ok');
    console.log('wrote', out, body.length);
    setTimeout(() => process.exit(0), 100);
  });
});
srv.listen(5199, '127.0.0.1', () => console.log('waiting on 127.0.0.1:5199'));
