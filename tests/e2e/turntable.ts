/** Renders every demo object's finished body from several sides (harness contact sheet + metrics). */
/* eslint-disable @typescript-eslint/no-explicit-any */
import * as THREE from 'three';
import { Creature } from '../../src/creature/creature';
import { specFromPayload } from '../../src/creature/factory';
import { ready } from './flows';
const app = () => (window as any).puffkin.app;
export const YAWS = [0, -35, 35, 75, 180];

export async function sheet(kinds: string[], size = 220) {
  await ready();
  const a = app(); a.running = false;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false });
  renderer.setSize(size, size, false);
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0xd9d4c8);
  scene.environment = a.stage.scene.environment; 
  const pm = new THREE.PMREMGenerator(renderer);
  const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js');
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.6;
  scene.add(new THREE.HemisphereLight(0xfffaf0, 0x8a7a6a, 0.5));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8); sun.position.set(2.5, 9, 6); scene.add(sun);
  const cam = new THREE.PerspectiveCamera(28, 1, 0.1, 50);
  const out = document.createElement('canvas'); out.width = size * (YAWS.length + 2); out.height = size * kinds.length;
  const g = out.getContext('2d')!;
  const info: Record<string, unknown> = {};
  for (const [row, kind] of kinds.entries()) {
    const t = a.source.toys.find((q: any) => q.kind === kind);
    const p = await a.vision.build(a.source.el, { x: t.x / 1280, y: t.y / 720 }, [], a.rawToWorld(), a.stage.holeScale, true);
    if (!p.ok) { info[kind] = p.reason; continue; }
    const { x0, y0, w, h } = p.tex, k = size / Math.max(w, h);
    g.drawImage(a.source.el, x0, y0, w, h, 0, row * size, w * k, h * k);
    const c2 = document.createElement('canvas'); c2.width = w; c2.height = h;
    c2.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(p.thumb.data), w, h), 0, 0);
    g.drawImage(c2, size, row * size, w * k, h * k);
    info[kind] = { label: p.label, shape: p.shape, verts: p.body.positions.length / 3, px: `${w}x${h}`, maxH: +p.body.maxHeight.toFixed(2) };
    const r = specFromPayload(p); if (!r.ok) continue;
    const c: any = new Creature(r.spec, { onLand() {}, onChirp() {}, onStep() {} });
    c.setPhotoMix?.(0.38); c.body.scale.z = 1;
    const holder = new THREE.Group(); holder.add(c.body); scene.add(holder);
    const b = p.body.bounds, R = Math.max(b.maxX - b.minX, b.maxY - b.minY);
    c.body.position.set(-(b.minX + b.maxX) / 2, -(b.minY + b.maxY) / 2, 0);
    cam.position.set(0, R * 0.25, R * 2.7); cam.lookAt(0, 0, 0);
    for (const [i, yaw] of YAWS.entries()) {
      holder.rotation.y = (yaw * Math.PI) / 180;
      renderer.render(scene, cam);
      g.drawImage(renderer.domElement, size * (i + 2), row * size);
    }
    scene.remove(holder);
  }
  renderer.dispose();
  return { png: out.toDataURL('image/png'), info };
}
