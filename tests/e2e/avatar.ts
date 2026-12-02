/** Harness page code for the mini-you: contact sheets and measurements of the real avatar. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { VisionClient } from '../../src/vision/client';
import { scanFrame } from '../../src/mini/scan';
import { Avatar, Wardrobe } from '../../src/mini/avatar';
import { boundaryLoops } from '../../src/mini/head';

const KEY = [20, 230, 40];
async function fixture(url: string, key: boolean, v: VisionClient) {
  const im = await createImageBitmap(await (await fetch(url)).blob());
  // a webcam framing: the head fills less of the square, chest below
  const S = 640, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#8a8d92'; g.fillRect(0, 0, S, S);
  const w = S * 0.5; g.drawImage(im, (S - w) / 2, S * 0.08, w, w);
  // a checked shirt below the photo (the photo ends at the shoulders)
  g.save(); g.beginPath(); g.moveTo(S * 0.4, S * 0.5); g.quadraticCurveTo(S * 0.5, S * 0.62, S * 0.6, S * 0.5); g.lineTo(S * 0.86, S * 0.62); g.lineTo(S * 0.92, S); g.lineTo(S * 0.08, S); g.lineTo(S * 0.14, S * 0.62); g.closePath(); g.clip();
  g.fillStyle = '#2f5d7c'; g.fillRect(0, 0, S, S); g.fillStyle = 'rgba(230,240,245,.35)'; for (let k = 0; k < 24; k++) { g.fillRect(k * 28, 0, 8, S); g.fillRect(0, k * 28, S, 8); }
  g.fillStyle = '#f2b233'; g.beginPath(); g.arc(S * 0.5, S * 0.78, 26, 0, 7); g.fill(); g.restore();
  if (key) {
    const r = await v.mesh(await createImageBitmap(cv), true);
    const m = r!.mask!, d = g.getImageData(0, 0, S, S);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const a = m.data[Math.floor((y / S) * m.h) * m.w + Math.floor((x / S) * m.w)], k = Math.max(0, Math.min(1, (a - 0.25) / 0.5)), i = (y * S + x) * 4;
      for (let c = 0; c < 3; c++) d.data[i + c] = d.data[i + c] * k + KEY[c] * (1 - k);
    }
    g.putImageData(d, 0, 0);
  }
  return cv;
}

export async function run(url = '/faces/woman.jpg') {
  const v = new VisionClient(); await v.init({ hands: false, person: false, face: false, mesh: true });
  const size = 230;
  const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
  r.setSize(size, size, false); r.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(r); scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.6;
  scene.add(new THREE.HemisphereLight(0xfffaf0, 0x8a7a6a, 0.5)); const sun = new THREE.DirectionalLight(0xffffff, 1.8); sun.position.set(2.5, 9, 6); scene.add(sun);
  const cam = new THREE.PerspectiveCamera(24, 1, 0.05, 50);
  const YAW = [0, 30, 64, 90, -90, 180];
  const out = document.createElement('canvas'); out.width = size * 7; out.height = size * 5;
  const g = out.getContext('2d', { willReadFrequently: true })!; g.fillStyle = '#d9d4c8'; g.fillRect(0, 0, out.width, out.height);
  const M: Record<string, any> = {};
  let realHead: Float32Array | null = null; let realScan: any = null;
  for (const [row, key] of [[0, false], [1, true]] as const) {
    const cv = await fixture(url, key, v);
    const s = await scanFrame(cv, v);
    if (!s) return { error: 'no scan' };
    g.drawImage(cv, 0, row * size, size, size);
    const w = new Wardrobe(s), av = new Avatar(w); scene.add(av.root);
    av.update({ dist: 0, speed: 0, dir: 1, state: 'dead', t: 0, seed: 0 }, 1); av.turn.rotation.y = 0;
    let leak = 0, n = 0;
    const headOnly = new THREE.Scene(); headOnly.environment = scene.environment; headOnly.environmentIntensity = 0.6; headOnly.add(new THREE.HemisphereLight(0xfffaf0, 0x8a7a6a, 0.5), sun.clone());
    const hi = av.head.children[0], hiP = hi.position.clone();
    for (const [i, yaw] of YAW.entries()) {
      av.root.rotation.y = (yaw * Math.PI) / 180;
      cam.position.set(0, 0.84, 1.15); cam.lookAt(0, 0.82, 0);
      r.render(scene, cam); g.drawImage(r.domElement, size * (i + 1), row * size);
      const t = document.createElement('canvas'); t.width = t.height = size; const tg = t.getContext('2d')!; hi.position.set(0, 0, 0.0); hi.rotation.y = (yaw * Math.PI) / 180; headOnly.add(hi); cam.position.set(0, 0.1, 7); cam.lookAt(0, 0.1, 0); r.render(headOnly, cam); tg.drawImage(r.domElement, 0, 0); av.head.add(hi); hi.position.copy(hiP); hi.rotation.y = 0; const d = tg.getImageData(0, 0, size, size).data;
      let x0 = size, x1 = 0, y0 = size, y1 = 0;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const q = (y * size + x) * 4; if (d[q + 3] < 200) continue; n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); if (key && d[q + 1] > 1.35 * d[q] && d[q + 1] > 1.35 * d[q + 2] && d[q + 1] > 60) leak++; }
      if (!key) M[`headAspect${yaw}`] = +((x1 - x0) / (y1 - y0)).toFixed(2);
    }
    if (key) M.backgroundLeak = +(leak / n).toFixed(4);
    else {
      realScan = s; realHead = s.skull.positions;
      const idx: number[] = [...s.tris, ...Array.from(s.skull.indices, (i: number) => (i < 36 ? [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109][i] : 468 + i))];
      M.openEdgesLoops = boundaryLoops(idx).length;
      // sharp creases over the whole head
      const P = new Float32Array(468 * 3 + s.skull.positions.length); s.face.forEach((p: any, i: number) => P.set(p, i * 3)); P.set(s.skull.positions, 468 * 3);
      const V = (i: number) => new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      const nrm: THREE.Vector3[] = []; const eMap = new Map<string, number[]>();
      for (let t = 0; t < idx.length; t += 3) { const a = V(idx[t]), b = V(idx[t + 1]), c = V(idx[t + 2]); nrm.push(b.clone().sub(a).cross(c.clone().sub(a)).normalize()); for (let k = 0; k < 3; k++) { const p = idx[t + k], q = idx[t + ((k + 1) % 3)], key2 = p < q ? `${p},${q}` : `${q},${p}`; (eMap.get(key2) ?? eMap.set(key2, []).get(key2)!).push(t / 3); } }
      let sharp = 0, flips = 0, total = 0;
      for (const [k, ts] of eMap) if (ts.length === 2) { const [p] = k.split(',').map(Number); void p; total++; const c = nrm[ts[0]].dot(nrm[ts[1]]); if (c < 0.5) sharp++; if (c < -0.5) flips++; }
      M.sharpEdges = +(sharp / total).toFixed(3); M.flippedEdges = +(flips / total).toFixed(3);
      const nose = s.face[1], cheek = s.face[234]; M.noseDepth = +(nose[2] - cheek[2]).toFixed(2);
      const zs = []; for (let i = 2; i < s.skull.positions.length; i += 3) zs.push(s.skull.positions[i]); M.headDepth = +(nose[2] - Math.min(...zs)).toFixed(2);
      M.scan = { bald: s.bald, ears: s.ears, long: s.longHair, skin: s.skin, hair: s.hair, shirt: s.shirt, quality: +s.quality.toFixed(2) };
      // likeness: front view against the photo, inside the face
      av.root.rotation.y = 0; const oc = new THREE.OrthographicCamera(-0.62, 0.62, 0.35, -1.05, 0.01, 10);
      const inner = av.head.children[0]; oc.position.set(0, 0, 4); inner.updateMatrixWorld(true);
      const front = document.createElement('canvas'); front.width = front.height = 128;
      const old = inner.parent!; const solo = new THREE.Scene(); solo.environment = scene.environment; solo.environmentIntensity = 0.6; const p0 = inner.position.clone(); const F = s.frame; const B4 = new THREE.Matrix4().makeBasis(new THREE.Vector3(...F.ex), new THREE.Vector3(...F.ey), new THREE.Vector3(...F.ez)); inner.quaternion.setFromRotationMatrix(B4); inner.position.set(0, -0.15, 0).applyMatrix4(B4); solo.add(inner);
      solo.add(new THREE.HemisphereLight(0xfffaf0, 0x8a7a6a, 0.5)); const sn = sun.clone(); solo.add(sn);
      r.render(solo, oc); front.getContext('2d')!.drawImage(r.domElement, 0, 0, 128, 128);
      old.add(inner); inner.position.copy(p0); inner.quaternion.identity();
      const ph = document.createElement('canvas'); ph.width = ph.height = 128; const span = 2.5, k = s.headTex.width / span;
      ph.getContext('2d')!.drawImage(s.headTex, (span / 2 - 0.62) * k, (span / 2 - 0.35) * k, 1.24 * k, 1.4 * k, 0, 0, 128, 128);
      const A = front.getContext('2d')!.getImageData(0, 0, 128, 128).data, B = ph.getContext('2d')!.getImageData(0, 0, 128, 128).data;
      const la: number[] = [], lb: number[] = [];
      for (let y = 20; y < 118; y++) for (let x = 22; x < 106; x++) { const i = (y * 128 + x) * 4; if (A[i + 3] < 200) continue; la.push(A[i] * 0.3 + A[i + 1] * 0.59 + A[i + 2] * 0.11); lb.push(B[i] * 0.3 + B[i + 1] * 0.59 + B[i + 2] * 0.11); }
      const mean = (q: number[]) => q.reduce((x, y) => x + y, 0) / q.length, ma = mean(la), mb = mean(lb);
      let ab = 0, aa = 0, bb = 0; la.forEach((x, i) => { ab += (x - ma) * (lb[i] - mb); aa += (x - ma) ** 2; bb += (lb[i] - mb) ** 2; });
      g.drawImage(front, 0, 4 * size); g.drawImage(ph, 128, 4 * size);
      M.likeness = +(ab / Math.sqrt(aa * bb)).toFixed(3); M.brightness = +(ma / mb).toFixed(2);
    }
    scene.remove(av.root);
  }
  // short hair with ears showing, and no hair at all (forced on the same photo): shape check by eye
  { const cv = await fixture(url, false, v);
    for (const [k, f] of [{ ears: true }, { ears: true, bald: true }].entries()) {
      const s2 = await scanFrame(cv, v, f); if (!s2) continue;
      const av2 = new Avatar(new Wardrobe(s2)); scene.add(av2.root); av2.update({ dist: 0, speed: 0, dir: 1, state: 'dead', t: 0, seed: 0 }, 1); av2.turn.rotation.y = 0; cam.position.set(0, 0.9, 1.5); cam.lookAt(0, 0.82, 0);
      for (const [i, yaw] of [20, 64, 90].entries()) { av2.root.rotation.y = (yaw * Math.PI) / 180; r.render(scene, cam); g.drawImage(r.domElement, 1180 + (i + k * 3 - 2.2) * 140 * 0.5 * 2 - 260, 4 * size + 5 + 0, 140, 140); }
      scene.remove(av2.root);
    } }
  void realHead;
  // full body: walk cycle (toward the right) and other states
  const w = new Wardrobe(realScan), av = new Avatar(w); scene.add(av.root); av.root.rotation.y = 0;
  cam.position.set(0, 0.62, 3.1); cam.lookAt(0, 0.5, 0);
  for (let k = 0; k < 90; k++) av.update({ dist: 0, speed: 1, dir: 1, state: 'walk', t: 0, seed: 1 }, 1 / 30);
  for (let i = 0; i < 7; i++) { av.update({ dist: (i / 7) * Avatar.STRIDE, speed: 1, dir: 1, state: 'walk', t: i * 0.1, seed: 1 }, 1 / 30); r.render(scene, cam); g.drawImage(r.domElement, i * size, 2 * size); }
  const views: [number, any][] = [[0, 'dead'], [40, 'dead'], [90, 'dead'], [180, 'dead'], [0, 'fall'], [0, 'saved'], [-64, 'walk']];
  for (const [i, [yaw, st]] of views.entries()) { av.yaw = 0; av.update({ dist: 0.1, speed: st === 'walk' ? 1 : 0, dir: 1, state: st, t: 0.35, seed: 1 }, st === 'walk' ? 1e-6 : 1e-6); av.turn.rotation.y = 0; av.root.rotation.y = (yaw * Math.PI) / 180; r.render(scene, cam); g.drawImage(r.domElement, i * size, 3 * size); }
  av.root.rotation.y = 0;
  // real size in the app (about 100 px tall)
  for (let i = 0; i < 7; i++) { av.yaw = 1.12; av.update({ dist: i * 0.08, speed: 1, dir: 1, state: 'walk', t: i * 0.1, seed: 1 }, 1e-6); r.render(scene, cam); g.drawImage(r.domElement, i * 120 + 300, 4 * size + 60, 110, 110); }
  // feet: slip while planted, floor contact
  let slip = 0, pen = 0, gap = 0, last: THREE.Vector3[] | null = null, lastSt: boolean[] = [];
  const dtD = Avatar.STRIDE / 60; av.yaw = Math.PI / 2;
  for (let k = 0; k <= 120; k++) {
    const dist = k * dtD; av.yaw = Math.PI / 2; av.update({ dist, speed: 1, dir: 1, state: 'walk', t: 0, seed: 0 }, 1e-9); av.turn.rotation.y = Math.PI / 2; av.root.position.x = dist;
    const s = av.soles(), st = av.planted(dist);
    s.forEach((p, i) => { pen = Math.min(pen, p.y); if (last && st[i] && lastSt[i]) slip += Math.abs(p.x - last[i].x); });
    gap = Math.max(gap, Math.min(...s.map((p) => p.y))); last = s; lastSt = st;
  }
  M.footSlipPerStride = +(slip / 2 / 2 / Avatar.STRIDE).toFixed(3); M.footPenetration = +(-pen).toFixed(3); M.footGap = +gap.toFixed(3);
  // looks where it walks
  av.yaw = 0; for (let k = 0; k < 60; k++) av.update({ dist: k * 0.02, speed: 1, dir: 1, state: 'walk', t: k / 30, seed: 0 }, 1 / 30);
  av.root.position.x = 0; av.root.updateMatrixWorld(true);
  const look = new THREE.Vector3(0, 0, 1).transformDirection(av.head.matrixWorld); M.lookOffTravelDeg = Math.round(Math.acos(Math.min(1, look.x / Math.hypot(look.x, look.z))) * 57.3); M.lookOffViewerDeg = Math.round(Math.acos(look.z / Math.hypot(look.x, look.z)) * 57.3);
  return { png: out.toDataURL('image/png'), M };
}
