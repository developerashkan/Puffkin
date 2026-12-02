import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

/**
 * A small photoreal desk scene rendered once with PBR materials and soft daylight, used as the
 * "camera" in demo mode so the real cutout model, inpainting and lighting run on a believable
 * image. Units are metres, the camera sits where a laptop webcam would.
 */
export interface Toy { kind: string; x: number; y: number }

function noiseCanvas(w: number, h: number, paint: (g: CanvasRenderingContext2D, img: ImageData) => void) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const img = g.createImageData(w, h);
  paint(g, img);
  return c;
}

function rand(seed: number) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

function woodTexture(): THREE.Texture {
  const r = rand(7);
  const c = noiseCanvas(1024, 512, (g, img) => {
    const d = img.data;
    const knots = Array.from({ length: 5 }, () => ({ x: r() * 1024, y: r() * 512, s: 20 + r() * 40 }));
    for (let y = 0; y < 512; y++) for (let x = 0; x < 1024; x++) {
      let warp = Math.sin(x * 0.004 + Math.sin(y * 0.02) * 2) * 6;
      for (const k of knots) { const dd = Math.hypot(x - k.x, (y - k.y) * 3); warp += (k.s * 40) / (dd + 30); }
      const ring = Math.sin((y + warp) * 0.35) * 0.5 + 0.5;
      const fine = Math.sin((y + warp * 1.7) * 2.1 + x * 0.002) * 0.5 + 0.5;
      const v = 0.78 + ring * 0.14 + fine * 0.06 + (r() - 0.5) * 0.05;
      const i = (y * 1024 + x) * 4;
      d[i] = 182 * v; d[i + 1] = 128 * v; d[i + 2] = 84 * v; d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    // planks
    g.strokeStyle = 'rgba(60,35,20,0.45)'; g.lineWidth = 2;
    for (let y = 128; y < 512; y += 128) { g.beginPath(); g.moveTo(0, y); g.lineTo(1024, y); g.stroke(); }
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 1.2); t.anisotropy = 8;
  return t;
}

function plasterTexture(): THREE.Texture {
  const r = rand(11);
  const c = noiseCanvas(512, 512, (g, img) => {
    const d = img.data;
    for (let i = 0; i < 512 * 512; i++) {
      const v = 0.94 + (r() - 0.5) * 0.05;
      d[i * 4] = 236 * v; d[i * 4 + 1] = 230 * v; d[i * 4 + 2] = 219 * v; d[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    g.filter = 'blur(1px)'; g.drawImage(g.canvas, 0, 0); g.filter = 'none';
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(4, 3);
  return t;
}

function artTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 300; c.height = 400;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f4efe4'; g.fillRect(0, 0, 300, 400);
  const cols = ['#e07a5f', '#3d405b', '#81b29a', '#f2cc8f'];
  cols.forEach((col, i) => { g.fillStyle = col; g.beginPath(); g.arc(90 + (i % 2) * 120, 110 + Math.floor(i / 2) * 170, 70, 0, Math.PI * 2); g.fill(); });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Lock screen: wallpaper, clock, a few icons. */
function phoneScreen(): THREE.Texture {
  const c = document.createElement('canvas'); c.width = 256; c.height = 552;
  const g = c.getContext('2d')!;
  const gr = g.createLinearGradient(0, 0, 256, 552); gr.addColorStop(0, '#3a2f8f'); gr.addColorStop(0.55, '#c3407a'); gr.addColorStop(1, '#f39c52');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 552);
  g.fillStyle = 'rgba(255,255,255,0.92)'; g.font = '300 72px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText('9:41', 128, 150);
  g.font = '500 18px system-ui, sans-serif'; g.fillText('Tuesday 1 December', 128, 92);
  const icons = ['#34c759', '#0a84ff', '#ff9f0a', '#ff375f'];
  icons.forEach((col, i) => { g.fillStyle = col; g.beginPath(); g.roundRect(26 + i * 56, 470, 44, 44, 11); g.fill(); });
  g.fillStyle = 'rgba(255,255,255,0.6)'; g.beginPath(); g.roundRect(78, 532, 100, 6, 3); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function watchFace(): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f6f3ea'; g.fillRect(0, 0, 256, 256);
  g.translate(128, 128); g.strokeStyle = '#222'; g.lineCap = 'round';
  for (let i = 0; i < 12; i++) { g.save(); g.rotate((i / 12) * Math.PI * 2); g.lineWidth = i % 3 ? 4 : 8; g.beginPath(); g.moveTo(0, -112); g.lineTo(0, i % 3 ? -98 : -88); g.stroke(); g.restore(); }
  g.lineWidth = 9; g.beginPath(); g.moveTo(0, 0); g.lineTo(52, -38); g.stroke();
  g.lineWidth = 6; g.beginPath(); g.moveTo(0, 0); g.lineTo(-12, -92); g.stroke();
  g.strokeStyle = '#d0302a'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(0, 18); g.lineTo(40, -98); g.stroke();
  g.fillStyle = '#222'; g.beginPath(); g.arc(0, 0, 8, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function lathe(points: [number, number][], segs = 64) {
  return new THREE.LatheGeometry(points.map(([x, y]) => new THREE.Vector2(x, y)), segs);
}

export function renderDemoRoom(width = 1280, height = 720): { canvas: HTMLCanvasElement; toys: Toy[] } {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.15;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environmentIntensity = 0.55;
  scene.background = new THREE.Color(0xe9e3d8);

  const camera = new THREE.PerspectiveCamera(52, width / height, 0.01, 20);
  camera.position.set(0, 1.08, 0.78);
  camera.lookAt(0, 0.86, -0.12);

  // daylight from a window on the left
  const sun = new THREE.DirectionalLight(0xfff1dc, 3.2);
  sun.position.set(-1.6, 2.4, 1.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 7; sun.shadow.blurSamples = 16;
  sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.01;
  const sc = sun.shadow.camera; sc.left = -1; sc.right = 1; sc.top = 1; sc.bottom = -1; sc.near = 0.5; sc.far = 6;
  scene.add(sun, sun.target);
  scene.add(new THREE.HemisphereLight(0xdfe8f5, 0x8a6a4a, 0.9));
  const fill = new THREE.PointLight(0xffe2c0, 0.6, 4); fill.position.set(0.8, 1.4, 0.8); scene.add(fill);

  // wall + skirting + framed print
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(6, 3), new THREE.MeshStandardMaterial({ map: plasterTexture(), roughness: 0.95 }));
  wall.position.set(0, 1.3, -0.55); wall.receiveShadow = true; scene.add(wall);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.44, 0.025), new THREE.MeshStandardMaterial({ color: 0x2b2420, roughness: 0.5 }));
  frame.position.set(-0.42, 1.18, -0.535); frame.castShadow = true; scene.add(frame);
  const art = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.38), new THREE.MeshStandardMaterial({ map: artTexture(), roughness: 0.8 }));
  art.position.set(-0.42, 1.18, -0.521); scene.add(art);

  // table
  const tableMat = new THREE.MeshPhysicalMaterial({ map: woodTexture(), roughness: 0.42, clearcoat: 0.45, clearcoatRoughness: 0.25 });
  const table = new THREE.Mesh(new THREE.BoxGeometry(3, 0.04, 1.3), tableMat);
  table.position.set(0, 0.73, 0.05); table.receiveShadow = true; table.castShadow = true; scene.add(table);

  const toys: { kind: string; obj: THREE.Object3D; h: number }[] = [];
  const place = (kind: string, obj: THREE.Object3D, x: number, z: number, h: number) => {
    obj.position.set(x, 0.75, z);
    obj.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    scene.add(obj); toys.push({ kind, obj, h });
  };

  // ceramic mug
  const mug = new THREE.Group();
  const glaze = new THREE.MeshPhysicalMaterial({ color: 0x2c7a8c, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.08 });
  const inside = new THREE.MeshPhysicalMaterial({ color: 0xf3efe6, roughness: 0.2, clearcoat: 1, side: THREE.BackSide });
  mug.add(new THREE.Mesh(lathe([[0, 0], [0.036, 0], [0.04, 0.004], [0.042, 0.05], [0.043, 0.098], [0.0395, 0.1]]), glaze));
  mug.add(new THREE.Mesh(lathe([[0.0395, 0.1], [0.038, 0.05], [0.034, 0.008], [0, 0.007]]), inside));
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.0075, 16, 32, Math.PI), glaze);
  handle.rotation.z = -Math.PI / 2; handle.position.set(0.042, 0.052, 0); mug.add(handle);
  mug.rotation.y = -0.5;
  place('mug', mug, 0.02, -0.02, 0.05);

  // rubber duck
  const duck = new THREE.Group();
  const yellow = new THREE.MeshPhysicalMaterial({ color: 0xffcc1a, roughness: 0.32, clearcoat: 0.7, clearcoatRoughness: 0.2 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), yellow); body.scale.set(0.062, 0.042, 0.05); body.position.y = 0.04; duck.add(body);
  const tail = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), yellow); tail.scale.set(0.03, 0.025, 0.025); tail.position.set(0.05, 0.06, 0); tail.rotation.z = -0.6; duck.add(tail);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.033, 48, 32), yellow); head.position.set(-0.03, 0.098, 0); duck.add(head);
  const beak = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshPhysicalMaterial({ color: 0xff7a1a, roughness: 0.35, clearcoat: 0.6 }));
  beak.scale.set(0.022, 0.009, 0.018); beak.position.set(-0.062, 0.092, 0); duck.add(beak);
  for (const s of [-1, 1]) { const e = new THREE.Mesh(new THREE.SphereGeometry(0.0055, 16, 12), new THREE.MeshPhysicalMaterial({ color: 0x111111, roughness: 0.1, clearcoat: 1 })); e.position.set(-0.05, 0.108, s * 0.017); duck.add(e); }
  duck.rotation.y = 0.55; // three-quarter view, beak toward the camera
  place('duck', duck, -0.25, 0.02, 0.06);

  // apple
  const apple = new THREE.Group();
  const appleGeo = new THREE.SphereGeometry(0.038, 48, 32);
  const pos = appleGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) { const y = pos.getY(i); const dip = Math.exp(-((0.038 - Math.abs(y)) ** 2) / 0.00008) * 0.008; pos.setY(i, y * 0.9 - Math.sign(y) * dip); }
  appleGeo.computeVertexNormals();
  const appleMesh = new THREE.Mesh(appleGeo, new THREE.MeshPhysicalMaterial({ color: 0xb3202a, roughness: 0.28, clearcoat: 0.8, clearcoatRoughness: 0.2, sheen: 0.4, sheenColor: new THREE.Color(0xffb0a0) }));
  appleMesh.position.y = 0.034; apple.add(appleMesh);
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.0018, 0.0025, 0.02), new THREE.MeshStandardMaterial({ color: 0x4a3020 }));
  stem.position.y = 0.072; stem.rotation.z = 0.25; apple.add(stem);
  place('apple', apple, 0.12, 0.15, 0.035);

  // potted plant
  const plant = new THREE.Group();
  plant.add(new THREE.Mesh(lathe([[0, 0], [0.035, 0], [0.045, 0.07], [0.05, 0.075], [0.05, 0.085], [0.044, 0.085], [0, 0.08]]), new THREE.MeshStandardMaterial({ color: 0xc0623a, roughness: 0.85 })));
  const leafMat = new THREE.MeshPhysicalMaterial({ color: 0x3f8f4a, roughness: 0.45, clearcoat: 0.3 });
  for (let i = 0; i < 7; i++) {
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), leafMat);
    const a = (i / 7) * Math.PI * 2;
    leaf.scale.set(0.012, 0.07 + (i % 3) * 0.015, 0.03);
    leaf.position.set(Math.cos(a) * 0.018, 0.13, Math.sin(a) * 0.018);
    leaf.rotation.set(Math.sin(a) * 0.5, a, Math.cos(a) * 0.5);
    plant.add(leaf);
  }
  place('plant', plant, 0.36, -0.2, 0.1);

  // books
  const books = new THREE.Group();
  [0x384e77, 0xe7d7c1, 0x8c3b3b].forEach((c, i) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.2 - i * 0.015, 0.025, 0.14), new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 }));
    b.position.y = 0.0125 + i * 0.025; b.rotation.y = (i - 1) * 0.08; books.add(b);
  });
  place('books', books, -0.5, -0.25, 0.04);

  // smartphone propped up, screen on
  const phone = new THREE.Group();
  const shell = new THREE.Mesh(new RoundedBoxGeometry(0.072, 0.148, 0.009, 4, 0.008), new THREE.MeshPhysicalMaterial({ color: 0x1c1d22, roughness: 0.25, metalness: 0.6, clearcoat: 1 }));
  phone.add(shell);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.064, 0.138), new THREE.MeshPhysicalMaterial({ map: phoneScreen(), emissiveMap: phoneScreen(), emissive: new THREE.Color(0.55, 0.55, 0.55), roughness: 0.05, clearcoat: 1 }));
  screen.position.z = 0.0047; phone.add(screen);
  phone.position.y = 0.072; phone.rotation.x = -0.18;
  const phoneHolder = new THREE.Group(); phoneHolder.add(phone); phoneHolder.rotation.y = 0.12;
  place('phone', phoneHolder, -0.13, -0.32, 0.075);

  // wristwatch on a little stand, face to the camera
  const watch = new THREE.Group();
  const steel = new THREE.MeshPhysicalMaterial({ color: 0xc9cdd2, roughness: 0.18, metalness: 1 });
  const caseM = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.021, 0.01, 64), steel); caseM.rotation.x = Math.PI / 2; caseM.position.y = 0.052; watch.add(caseM);
  const face = new THREE.Mesh(new THREE.CircleGeometry(0.018, 64), new THREE.MeshPhysicalMaterial({ map: watchFace(), roughness: 0.1, clearcoat: 1 }));
  face.position.set(0, 0.052, 0.0052); watch.add(face);
  const strap = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.006, 16, 64), new THREE.MeshStandardMaterial({ color: 0x5a3a26, roughness: 0.6 }));
  // the strap loops behind the case (as on a shop stand), so the dial faces the camera unblocked
  strap.scale.set(1, 1.05, 0.62); strap.rotation.y = Math.PI / 2; strap.position.set(0, 0.04, -0.042); watch.add(strap);
  watch.rotation.y = -0.2; watch.scale.setScalar(1.9);
  place('watch', watch, 0.29, 0.17, 0.1);

  renderer.render(scene, camera);

  // webcam look: slight softness, sensor noise and vignette
  const out = document.createElement('canvas');
  out.width = width; out.height = height;
  const g = out.getContext('2d', { willReadFrequently: true })!;
  g.filter = 'blur(0.6px) saturate(1.05)';
  g.drawImage(canvas, 0, 0);
  g.filter = 'none';
  const img = g.getImageData(0, 0, width, height);
  const r = rand(3);
  for (let i = 0; i < width * height; i++) {
    const n = (r() - 0.5) * 9;
    img.data[i * 4] += n; img.data[i * 4 + 1] += n; img.data[i * 4 + 2] += n;
  }
  g.putImageData(img, 0, 0);
  const vg = g.createRadialGradient(width / 2, height / 2, height * 0.45, width / 2, height / 2, height * 0.95);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.28)');
  g.fillStyle = vg; g.fillRect(0, 0, width, height);

  const v = new THREE.Vector3();
  const toyPx = toys.map((t) => {
    t.obj.getWorldPosition(v); v.y += t.h; v.project(camera);
    return { kind: t.kind, x: (v.x * 0.5 + 0.5) * width, y: (-v.y * 0.5 + 0.5) * height };
  });
  renderer.dispose();
  pmrem.dispose();
  renderer.forceContextLoss();
  return { canvas: out, toys: toyPx };
}
