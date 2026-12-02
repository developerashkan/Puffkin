import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Scan } from './scan';
import { OVAL } from './head';
import { footAt, legIK } from './gait';

/**
 * A little 3D you: your face surface and skull, your shirt, jeans, sneakers, real knees and elbows.
 * Every avatar shares one wardrobe (geometry + materials), so a crowd costs almost nothing.
 * The whole figure is 1 unit tall, feet at the origin, facing +z.
 */
const HEAD = 0.27;               // head units (face width) → figure units
const HIP = 0.36, THIGH = 0.18, SHIN = 0.175, ANKLE = 0.035;
const SHOULDER_Y = 0.615, SHOULDER_X = 0.135, UPPER = 0.12, FORE = 0.115;
const NECK_Y = 0.635, HEAD_Y = 0.815;

const rgb = (c: number[]) => new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);

/** Closed loft through superelliptic rings (y, half-width, half-depth, z offset). */
function loft(rings: [number, number, number, number?][], seg = 32, pw = 2.4, caps = true): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const y0 = rings[0][0], y1 = rings[rings.length - 1][0];
  for (const [y, rx, rz, oz] of rings) for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    pos.push(Math.sign(s) * Math.pow(Math.abs(s), 2 / pw) * rx, y, Math.sign(c) * Math.pow(Math.abs(c), 2 / pw) * rz + (oz ?? 0));
    uv.push(i / seg, (y - y0) / (y1 - y0));
  }
  const R = seg + 1;
  for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < seg; i++) { const a = j * R + i, b = a + 1, c = a + R, d = c + 1; idx.push(a, b, c, b, d, c); }
  if (caps) for (const [j, flip] of [[0, true], [rings.length - 1, false]] as const) {
    const r = rings[j], k = pos.length / 3; pos.push(0, r[0], r[3] ?? 0); uv.push(0.5, j ? 1 : 0);
    for (let i = 0; i < seg; i++) flip ? idx.push(k, j * R + i + 1, j * R + i) : idx.push(k, j * R + i, j * R + i + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // same normal on both sides of the texture seam
  const n = g.attributes.normal as THREE.BufferAttribute;
  for (let j = 0; j < rings.length; j++) { const a = j * R, b = a + seg; const v = new THREE.Vector3(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize(); n.setXYZ(a, v.x, v.y, v.z); n.setXYZ(b, v.x, v.y, v.z); }
  return g;
}
/** A limb section from the joint at the origin down to -len, rounded at both ends. */
function section(len: number, r0: number, r1: number, flat = 0.95): THREE.BufferGeometry {
  const rings: [number, number, number][] = [];
  for (let k = 0; k <= 6; k++) { const a = (k / 6) * Math.PI / 2; rings.push([-len - Math.cos(a) * r1, Math.max(1e-4, Math.sin(a) * r1), Math.max(1e-4, Math.sin(a) * r1 * flat)]); }
  for (let k = 1; k < 8; k++) { const t = k / 8; const r = r1 + (r0 - r1) * t + Math.sin(t * Math.PI) * 0.06 * r0; rings.push([-len * (1 - t), r, r * flat]); }
  for (let k = 0; k <= 6; k++) { const a = (k / 6) * Math.PI / 2; rings.push([Math.sin(a) * r0, Math.max(1e-4, Math.cos(a) * r0), Math.max(1e-4, Math.cos(a) * r0 * flat)]); }
  return loft(rings, 18, 2, false);
}
const ball = (rx: number, ry: number, rz: number, x = 0, y = 0, z = 0, seg = 20) => { const g = new THREE.SphereGeometry(1, seg, Math.round(seg * 0.7)); g.scale(rx, ry, rz); g.translate(x, y, z); return g; };

/** Front of the cloth from the photo, sides and back plain. */
function photoMaterial(tex: THREE.Texture, plain: THREE.Color, second: THREE.Color, rough: number, photoLit: number) {
  const m = new THREE.MeshPhysicalMaterial({ map: tex, roughness: rough, specularIntensity: 0.25, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: photoLit });
  m.color.setScalar(1 - photoLit * 0.75);
  const u = { uPlain: { value: plain }, uSecond: { value: second }, uLit: { value: photoLit } };
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aMix; varying vec2 vMix; varying vec3 vObj;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvMix = aMix; vObj = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 vMix; varying vec3 vObj; uniform vec3 uPlain; uniform vec3 uSecond; uniform float uLit;
      vec3 plainTone(){
        float st = sin(atan(vObj.x, -vObj.z - 0.2) * 46.0 + sin(vObj.y * 9.0) * 1.6) * 0.5 + 0.5;
        float st2 = sin(atan(vObj.x, -vObj.z - 0.2) * 121.0 + vObj.y * 7.0) * 0.5 + 0.5;
        return mix(uPlain, uSecond * (0.82 + 0.16 * st + 0.1 * st2), vMix.y);
      }`)
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, plainTone() * (1.0 - uLit * 0.75), vMix.x);')
      .replace('#include <emissivemap_fragment>', 'vec3 eTex = texture2D(emissiveMap, vEmissiveMapUv).rgb; totalEmissiveRadiance *= mix(eTex, plainTone(), vMix.x);');
  };
  return m;
}

export class Wardrobe {
  readonly headGeo: THREE.BufferGeometry; readonly faceGeo: THREE.BufferGeometry;
  readonly headMat: THREE.Material; readonly faceMat: THREE.MeshPhysicalMaterial;
  readonly torso: THREE.BufferGeometry; readonly shirtMat: THREE.Material; readonly shirtPlain: THREE.MeshPhysicalMaterial;
  readonly skinMat: THREE.MeshPhysicalMaterial; readonly hairMat: THREE.MeshPhysicalMaterial; readonly jeans: THREE.MeshPhysicalMaterial;
  readonly extras: { geo: THREE.BufferGeometry; mat: THREE.Material }[] = [];
  readonly upperArm = section(UPPER, 0.04, 0.034); readonly foreArm = section(FORE, 0.034, 0.027);
  readonly thigh = section(THIGH, 0.062, 0.05); readonly shin = section(SHIN, 0.05, 0.042);
  readonly pelvis = loft([[-0.055, 0.05, 0.05], [-0.04, 0.085, 0.07], [0, 0.112, 0.082], [0.05, 0.118, 0.083], [0.07, 0.112, 0.078]], 28, 2.3);
  readonly hand: THREE.BufferGeometry; readonly shoe: { geo: THREE.BufferGeometry; mat: THREE.Material }[];
  readonly neck = loft([[0, 0.05, 0.048], [0.05, 0.042, 0.042], [0.11, 0.044, 0.046]], 20, 2);
  liveTex: THREE.CanvasTexture | null = null;

  constructor(readonly scan: Scan) {
    const tex = (c: HTMLCanvasElement) => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
    const skin = rgb(scan.skin), hair = rgb(scan.hair), shirt = rgb(scan.shirt);
    const headTex = tex(scan.headTex);
    // --- one welded head so shading runs smoothly from face to skull; drawn as two groups
    const sk = scan.skull, nF = 468, nS = sk.positions.length / 3;
    const whole = new Float32Array((nF + nS) * 3);
    scan.face.forEach((p, i) => whole.set(p, i * 3)); whole.set(sk.positions, nF * 3);
    const weld = (i: number) => (i < OVAL.length ? OVAL[i] : nF + i);
    const idx = [...scan.tris, ...Array.from(sk.indices, weld)];
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.BufferAttribute(whole, 3)); wg.setIndex(idx); wg.computeVertexNormals();
    const N = wg.attributes.normal as THREE.BufferAttribute;
    const part = (n: number, posOf: (i: number) => number, uv: Float32Array, mix: (i: number) => [number, number], index: ArrayLike<number>) => {
      const g = new THREE.BufferGeometry(); const p = new Float32Array(n * 3), nn = new Float32Array(n * 3), m = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) { const q = posOf(i); p.set([whole[q * 3], whole[q * 3 + 1], whole[q * 3 + 2]], i * 3); nn.set([N.getX(q), N.getY(q), N.getZ(q)], i * 3); m.set(mix(i), i * 2); }
      g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nn, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setAttribute('aMix', new THREE.BufferAttribute(m, 2)); g.setIndex(Array.from(index));
      return g;
    };
    this.faceGeo = part(nF, (i) => i, scan.faceUv, (i) => [scan.faceMix[i * 2], scan.faceMix[i * 2 + 1]], scan.tris);
    this.headGeo = part(nS, weld, scan.skullUv, (i) => [sk.mix[i], sk.hair[i]], sk.indices);
    this.headMat = photoMaterial(headTex, skin, hair, 0.72, 0.4);
    this.faceMat = photoMaterial(headTex, skin, hair, 0.72, 0.4);
    this.skinMat = new THREE.MeshPhysicalMaterial({ color: skin, roughness: 0.6, sheen: 0.3, sheenColor: new THREE.Color(0xffb090) });
    this.hairMat = new THREE.MeshPhysicalMaterial({ color: hair, roughness: 0.5, sheen: 0.6, sheenColor: hair.clone().lerp(new THREE.Color(0xffffff), 0.3), side: THREE.DoubleSide });
    this.jeans = new THREE.MeshPhysicalMaterial({ color: 0x35507c, roughness: 0.85, sheen: 0.4, sheenColor: new THREE.Color(0x8fa6cc) });
    this.shirtPlain = new THREE.MeshPhysicalMaterial({ color: shirt, roughness: 0.85, sheen: 0.4, sheenColor: shirt.clone().lerp(new THREE.Color(0xffffff), 0.4) });

    // --- ears and long hair
    for (const s of [-1, 1]) if (scan.ears[s < 0 ? 0 : 1]) {
      const shell = ball(0.055, 0.15, 0.095); shell.rotateY(s * 0.35); shell.rotateX(-0.1);
      const rim = new THREE.TorusGeometry(0.1, 0.028, 10, 24); rim.scale(0.8, 1.35, 1); rim.rotateY(Math.PI / 2 + s * 0.35);
      const lobe = ball(0.04, 0.05, 0.045, 0, -0.14, 0.02);
      for (const g of [shell, rim, lobe]) { g.translate(s * 0.55, 0.0, -0.17); this.extras.push({ geo: g, mat: this.skinMat }); }
    }
    const len = Math.max(...scan.longHair);
    if (len > 0.35) {
      const pos: number[] = [], id: number[] = [], A = 28, B = 12, bottom = -Math.min(1.25, len);
      for (let j = 0; j <= B; j++) for (let i = 0; i <= A; i++) {
        const t = j / B, a = (i / A - 0.5) * 4.5, side = a < 0 ? scan.longHair[0] : scan.longHair[1];
        const y = 0.35 + (bottom * Math.min(1, 0.35 + (side / len) * 0.65 + 0.35 * (1 - Math.abs(a) / 2.25)) - 0.35) * t;
        const r = 0.6 + 0.05 * Math.sin(t * Math.PI) - 0.05 * t + 0.014 * Math.sin(a * 11 + t * 3);
        pos.push(Math.sin(a) * r, y + 0.03 * Math.sin(a * 7) * t, -0.28 - Math.cos(a) * r * 0.95);
      }
      for (let j = 0; j < B; j++) for (let i = 0; i < A; i++) { const q = j * (A + 1) + i; id.push(q, q + A + 1, q + 1, q + 1, q + A + 1, q + A + 2); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(id); g.computeVertexNormals();
      this.extras.push({ geo: g, mat: this.hairMat });
    }

    // --- torso: front from the chest photo
    this.torso = loft([[0.335, 0.1, 0.072], [0.345, 0.122, 0.088], [0.4, 0.124, 0.092], [0.47, 0.122, 0.092], [0.54, 0.132, 0.092], [0.585, 0.14, 0.086], [0.612, 0.132, 0.076], [0.632, 0.095, 0.064], [0.645, 0.056, 0.053], [0.647, 0.05, 0.048]], 40, 2.3);
    const tp = this.torso.attributes.position as THREE.BufferAttribute, tn = this.torso.attributes.normal as THREE.BufferAttribute;
    const tuv = new Float32Array(tp.count * 2), tm = new Float32Array(tp.count * 2);
    for (let i = 0; i < tp.count; i++) {
      tuv.set([0.5 + tp.getX(i) / 0.36, 0.1 + ((tp.getY(i) - 0.335) / 0.31) * 0.82], i * 2);
      const back = 1 - Math.min(1, Math.max(0, (tn.getZ(i) - 0.0) / 0.45)); tm.set([back, 0], i * 2);
    }
    this.torso.setAttribute('uv', new THREE.BufferAttribute(tuv, 2)); this.torso.setAttribute('aMix', new THREE.BufferAttribute(tm, 2));
    this.shirtMat = photoMaterial(tex(scan.shirtTex), shirt, shirt, 0.85, 0.3);

    const fingers = [ball(0.028, 0.034, 0.02, 0, -0.03, 0), ball(0.022, 0.026, 0.018, 0, -0.055, 0.004), ball(0.011, 0.022, 0.011, 0, -0.03, 0.024)];
    this.hand = mergeGeometries(fingers)!;
    // --- sneaker: sole, upper, tongue, toe cap, laces (ankle at the origin, toe along +z)
    const sole = loft([[-ANKLE, 0.034, 0.072, 0.03], [-ANKLE + 0.004, 0.038, 0.076, 0.03], [-ANKLE + 0.013, 0.038, 0.076, 0.03], [-ANKLE + 0.015, 0.035, 0.073, 0.03]], 28, 2.6);
    const upper = loft([[-ANKLE + 0.014, 0.035, 0.071, 0.03], [-ANKLE + 0.026, 0.034, 0.064, 0.026], [-ANKLE + 0.037, 0.031, 0.05, 0.016], [-ANKLE + 0.047, 0.03, 0.037, 0.004], [-ANKLE + 0.06, 0.031, 0.034, -0.002]], 28, 2.3);
    const cap = ball(0.033, 0.017, 0.03, 0, -ANKLE + 0.019, 0.074);
    const laces = [0, 1, 2].map((k) => { const g = new THREE.TorusGeometry(0.02, 0.0035, 6, 14, Math.PI); g.rotateX(-0.7); g.translate(0, -ANKLE + 0.03 + (2 - k) * 0.006, 0.034 + k * 0.014); return g; });
    const white = new THREE.MeshPhysicalMaterial({ color: 0xf6f3ec, roughness: 0.5, clearcoat: 0.2 });
    const red = new THREE.MeshPhysicalMaterial({ color: 0xd8443f, roughness: 0.6 });
    this.shoe = [{ geo: mergeGeometries([sole, cap, ...laces].map((g) => { const q = g.index ? g.toNonIndexed() : g; q.deleteAttribute('uv'); return q; }))!, mat: white }, { geo: upper, mat: red }];
    void mergeVertices;
  }

  /** The player's current expression on every avatar (positions in head space + current photo). */
  setExpression(face: [number, number, number][], uv: Float32Array, canvas: HTMLCanvasElement) {
    const p = this.faceGeo.attributes.position as THREE.BufferAttribute;
    const oval = new Set(OVAL);
    for (let i = 0; i < 468; i++) if (!oval.has(i)) p.setXYZ(i, face[i][0], face[i][1], face[i][2]);
    p.needsUpdate = true;
    (this.faceGeo.attributes.uv as THREE.BufferAttribute).copyArray(uv).needsUpdate = true;
    if (!this.liveTex) {
      this.liveTex = new THREE.CanvasTexture(canvas); this.liveTex.colorSpace = THREE.SRGBColorSpace; this.liveTex.anisotropy = 8;
      this.faceMat.map = this.faceMat.emissiveMap = this.liveTex; this.faceMat.needsUpdate = true;
    }
    this.liveTex.needsUpdate = true;
  }
}

export interface Pose { dist: number; speed: number; dir: 1 | -1; state: 'walk' | 'fall' | 'saved' | 'dead'; t: number; seed: number }

export class Avatar {
  readonly root = new THREE.Group();
  readonly turn = new THREE.Group();
  private hips = new THREE.Group(); private chest = new THREE.Group(); readonly head = new THREE.Group();
  private legs: { hip: THREE.Group; knee: THREE.Group; ankle: THREE.Group; side: number }[] = [];
  private arms: { sh: THREE.Group; el: THREE.Group; side: number }[] = [];
  yaw = 0;
  /** Figure-units walked per full step cycle. */
  static STRIDE = 0.5;

  constructor(w: Wardrobe) {
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, to: THREE.Object3D) => { const q = new THREE.Mesh(g, m); q.castShadow = q.receiveShadow = true; to.add(q); return q; };
    this.root.add(this.turn); this.turn.add(this.hips); this.hips.position.y = HIP;
    mesh(w.pelvis, w.jeans, this.hips);
    this.chest.position.y = 0; this.hips.add(this.chest);
    const torso = mesh(w.torso, w.shirtMat, this.chest); torso.position.y = -HIP;
    const neck = mesh(w.neck, w.skinMat, this.chest); neck.position.set(0, NECK_Y - HIP, 0);
    this.head.position.set(0, HEAD_Y - HIP, 0); this.head.scale.setScalar(HEAD); this.chest.add(this.head);
    const inner = new THREE.Group(); inner.position.set(0, 0.0, 0.22); this.head.add(inner);
    mesh(w.headGeo, w.headMat, inner); mesh(w.faceGeo, w.faceMat, inner);
    for (const e of w.extras) mesh(e.geo, e.mat, inner);
    for (const side of [-1, 1]) {
      const hip = new THREE.Group(), knee = new THREE.Group(), ankle = new THREE.Group();
      hip.position.set(side * 0.06, 0, 0); knee.position.y = -THIGH; ankle.position.y = -SHIN;
      this.hips.add(hip); hip.add(knee); knee.add(ankle);
      mesh(w.thigh, w.jeans, hip); mesh(w.shin, w.jeans, knee); for (const s of w.shoe) mesh(s.geo, s.mat, ankle);
      this.legs.push({ hip, knee, ankle, side });
      const sh = new THREE.Group(), el = new THREE.Group(), hand = new THREE.Group();
      sh.position.set(side * SHOULDER_X, SHOULDER_Y - HIP - 0.03, 0); el.position.y = -UPPER; hand.position.y = -FORE;
      this.chest.add(sh); sh.add(el); el.add(hand);
      mesh(w.upperArm, w.shirtPlain, sh); mesh(w.foreArm, w.shirtPlain, el); mesh(w.hand, w.skinMat, hand); hand.rotation.y = side * 0.4;
      this.arms.push({ sh, el, side });
    }
  }

  /** `dist` = figure units walked so far. */
  update(p: Pose, dt: number) {
    const walk = p.state === 'walk' && p.speed > 0.01;
    const want = p.state === 'saved' ? p.t * 9 : p.state === 'fall' ? p.dir * 0.75 : p.dir * 1.12;
    this.yaw += (want - this.yaw) * Math.min(1, dt * (p.state === 'saved' ? 30 : 9));
    this.turn.rotation.y = this.yaw;
    const ph = p.dist / Avatar.STRIDE;
    const L = THIGH + SHIN;
    if (walk) {
      const feet = this.legs.map((l) => footAt(ph + (l.side > 0 ? 0 : 0.5), Avatar.STRIDE, 0.05));
      const bob = Math.cos(ph * Math.PI * 4) * -0.008;
      // as high as the straighter leg allows, so the knees bend naturally and the soles stay on the floor
      let h = L - 0.012 + bob;
      for (const f of feet) if (f.stance) h = Math.min(h, Math.sqrt(Math.max(0, (L - 0.002) ** 2 - f.z * f.z)));
      this.hips.position.y = h + ANKLE;
      this.legs.forEach((l, i) => {
        const f = feet[i];
        const roll = Math.max(0, f.pitch) * 0.045 + Math.max(0, -f.pitch) * 0.03; // ankle rises as the foot rolls
        const { hip, knee } = legIK(f.z, h - f.y - roll, THIGH, SHIN);
        l.hip.rotation.x = -hip; l.knee.rotation.x = knee; l.ankle.rotation.x = hip - knee + f.pitch;
      });
      const tw = Math.sin(ph * Math.PI * 2);
      this.hips.rotation.set(0.0, -tw * 0.09, Math.sin(ph * Math.PI * 2) * 0.03);
      this.chest.rotation.set(0.05, tw * 0.2, -Math.sin(ph * Math.PI * 2) * 0.03);
      this.arms.forEach((a) => { const s = Math.sin(ph * Math.PI * 2 + (a.side > 0 ? Math.PI : 0)); a.sh.rotation.set(-s * 0.5 + 0.12, 0, a.side * 0.1); a.el.rotation.x = -0.28 - Math.max(0, s) * 0.3; });
      // eyes on the road, with a little life
      this.head.rotation.set(0.03 + Math.sin(ph * Math.PI * 4) * 0.025, -tw * 0.1 + Math.sin(p.t * 0.9 + p.seed) * 0.1, Math.sin(ph * Math.PI * 2) * 0.03);
    } else {
      const f = p.state === 'fall';
      const k = Math.sin(p.t * (f ? 13 : 2) + p.seed);
      this.hips.position.y = HIP + (p.state === 'saved' ? Math.abs(Math.sin(p.t * 9)) * 0.12 : 0);
      this.hips.rotation.set(0, 0, f ? k * 0.1 : 0); this.chest.rotation.set(f ? -0.12 : 0, 0, 0);
      this.legs.forEach((l) => { const s = f ? Math.sin(p.t * 13 + l.side * 1.6) : 0; l.hip.rotation.x = -0.25 * (f ? 1 : 0) - s * 0.5; l.knee.rotation.x = f ? 0.6 + s * 0.35 : 0; l.ankle.rotation.x = f ? 0.3 : 0; });
      const up = f || p.state === 'saved';
      this.arms.forEach((a) => { a.sh.rotation.set(up ? 0.1 + Math.sin(p.t * 15 + a.side) * 0.25 : 0, 0, a.side * (up ? 2.45 : 0.1)); a.el.rotation.x = -0.25; });
      this.head.rotation.set(f ? -0.1 : 0, f ? 0 : Math.sin(p.t * 0.8 + p.seed) * 0.35, 0);
    }
  }
  /** World positions of both ankles' soles (harness). */
  soles(): THREE.Vector3[] { this.root.updateMatrixWorld(true); return this.legs.map((l) => l.ankle.localToWorld(new THREE.Vector3(0, -ANKLE, 0.03))); }
  planted(dist: number) { return this.legs.map((l) => { const f = footAt(dist / Avatar.STRIDE + (l.side > 0 ? 0 : 0.5), Avatar.STRIDE, 0.05); return f.stance && f.pitch === 0; }); }
}
