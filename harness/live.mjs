// node harness/live.mjs [label] — the real camera path in Chrome with a fake webcam: body mode,
// the scan, the minis walking, the face following. Fixed limits in limits.json.
import { launch } from './cdp.mjs';
import { serve } from './serve.mjs';
import { judge } from './judge.mjs';
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const FFMPEG = process.env.FFMPEG ?? (existsSync('C:/ffmpeg/ffmpeg-master-latest-win64-gpl/bin/ffmpeg.exe') ? 'C:/ffmpeg/ffmpeg-master-latest-win64-gpl/bin/ffmpeg.exe' : 'ffmpeg');
mkdirSync('harness/out', { recursive: true });
const label = process.argv[2] ?? 'live';
const s = await serve(5188);
const cam = resolve('harness/out/cam.mjpeg');
if (!existsSync(cam)) {
  const f = await launch();
  await f.goto(s.url);
  const b64 = await f.evaluate(`const im = await createImageBitmap(await (await fetch('/faces/woman.jpg')).blob());
    const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d');
    const w = g.createLinearGradient(0,0,1280,0); w.addColorStop(0,'#d8d2c6'); w.addColorStop(1,'#b9b2a5'); g.fillStyle = w; g.fillRect(0,0,1280,720);
    g.fillStyle = '#7b5b43'; g.fillRect(880, 120, 260, 340); g.fillStyle = '#e8e0d0'; g.fillRect(900,140,220,300);
    const P = document.createElement('canvas'); P.width = P.height = 300; const pg = P.getContext('2d'); pg.drawImage(im, 0, 0, 300, 300); pg.globalCompositeOperation = 'destination-in'; pg.beginPath(); pg.ellipse(162, 130, 112, 150, 0, 0, 7); pg.fill();
    g.save(); g.beginPath(); g.moveTo(590,360); g.lineTo(690,360); g.quadraticCurveTo(800,380,900,450); g.lineTo(950,720); g.lineTo(330,720); g.lineTo(380,450); g.quadraticCurveTo(480,380,590,360); g.closePath(); g.clip();
    g.fillStyle = '#2f5d7c'; g.fillRect(0,0,1280,720); g.fillStyle='rgba(230,240,245,.3)'; for (let k=0;k<60;k++){g.fillRect(k*30,0,8,720);g.fillRect(0,k*30,1280,8);} g.restore();
    g.fillStyle = '#c89f80'; g.beginPath(); g.ellipse(640, 365, 45, 40, 0, 0, 7); g.fill();
    g.drawImage(P, 478, 70);
    return c.toDataURL('image/png').split(',')[1];`);
  await f.close();
  writeFileSync('harness/out/cam.png', Buffer.from(b64, 'base64'));
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-loop', '1', '-t', '4', '-framerate', '12', '-i', 'harness/out/cam.png', '-vf', "zoompan=z='1.02':x='iw*0.01+iw*0.004*sin(on/6)':y='ih*0.01':d=1:s=1280x720:fps=12,noise=alls=6:allf=t", '-pix_fmt', 'yuvj420p', '-c:v', 'mjpeg', '-q:v', '3', cam]);
}
const b = await launch(['--window-size=960,600', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${cam.replaceAll('\\', '/')}`]);
const shot = async (n) => { const r = await b.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`harness/out/${label}-${n}.png`, Buffer.from(r.data, 'base64')); };
try {
  await b.goto(s.url);
  await b.evaluate(`void window.puffkin.app.start('camera'); for (let i=0;i<600 && !window.puffkin.app.running;i++) await new Promise(r=>setTimeout(r,200)); window.puffkin.app.setMode('body'); return 1`);
  console.log('app running'); const t0 = Date.now();
  let ready = false;
  for (let k = 0; k < 40 && !ready; k++) {
    await new Promise((r) => setTimeout(r, 4000));
    const st = await b.evaluate(`const a = window.puffkin.app, c = a.crowd; return { ready: c.ready, scans: c.scans, face: !!a.vision.face, busy: a.vision.busy, meshBusy: a.vision.meshBusy, pend: a.vision.pending.size, fps: Math.round(a.fps*10)/10, err: a.vision.lastError || a.lastError, del: JSON.stringify(a.vision.delegates) }`);
    console.log(JSON.stringify(st)); ready = st.ready;
  }
  const M = { scanned: ready ? 1 : 0, scanSeconds: +((Date.now() - t0) / 1000).toFixed(1) };
  console.log('scan', ready, M.scanSeconds); await new Promise((r) => setTimeout(r, 16000)); await shot('a');
  await b.evaluate(`const a = window.puffkin.app; a.running = false; a.advance(4); return 1`); await shot('b');
  Object.assign(M, await b.evaluate(`const a = window.puffkin.app, c = a.crowd; return { minis: c.avatars.size, critters: a.body.world.critters.filter(q=>q.state==='walk'||q.state==='fall').length, expression: c.wardrobe?.liveTex ? 1 : 0, quality: c.scan?.quality ?? 0, errors: a.lastError ? 1 : 0, err: a.lastError, info: JSON.stringify({ears:c.scan?.ears,long:c.scan?.longHair,bald:c.scan?.bald,shirt:c.scan?.shirt}) }`));
  console.log(M.err, M.info);
  process.exitCode = judge('live', M, JSON.parse(readFileSync('harness/limits.json')).live) ? 0 : 1;
  if (b.logs.length) console.log('page errors', b.logs.slice(0, 3));
} finally { await b.close(); s.close(); }
