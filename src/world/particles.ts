import * as THREE from 'three';
import { rand } from '../util/math';

export type Shape = 0 | 1 | 2 | 3; // disc | confetti square | star | heart
export interface Burst {
  pos: THREE.Vector3; count: number; colors: THREE.ColorRepresentation[];
  speed?: [number, number]; up?: number; size?: [number, number]; life?: [number, number];
  gravity?: number; drag?: number; shape?: Shape; spread?: number; dir?: THREE.Vector3;
}

const VERT = /* glsl */`
attribute float aSize; attribute float aAlpha; attribute float aShape; attribute float aSpin;
attribute vec3 aColor;
varying vec3 vColor; varying float vAlpha; varying float vShape; varying float vSpin;
void main(){
  vColor = aColor; vAlpha = aAlpha; vShape = aShape; vSpin = aSpin;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * (900.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const FRAG = /* glsl */`
varying vec3 vColor; varying float vAlpha; varying float vShape; varying float vSpin;
float star(vec2 p){ float a = atan(p.y,p.x); float r = length(p); float k = 0.5+0.22*cos(5.0*a); return r - k*0.9; }
float heart(vec2 p){ p.y = -p.y + 0.25; p *= 1.25; float a = atan(p.x,p.y)/3.14159; float r = length(p);
  float h = abs(a); float d = (13.0*h - 22.0*h*h + 10.0*h*h*h)/(6.0-5.0*h); return r - d*0.5; }
void main(){
  vec2 p = gl_PointCoord*2.0-1.0;
  float c = cos(vSpin), s = sin(vSpin); p = mat2(c,-s,s,c)*p;
  float a = 1.0;
  if (vShape < 0.5) { float d = length(p); a = smoothstep(1.0, 0.6, d); }
  else if (vShape < 1.5) { a = step(abs(p.x), 0.8) * step(abs(p.y), 0.45); }
  else if (vShape < 2.5) { a = smoothstep(0.05, -0.05, star(p)); }
  else { a = smoothstep(0.05, -0.05, heart(p)); }
  if (a * vAlpha < 0.02) discard;
  gl_FragColor = vec4(vColor, a * vAlpha);
}`;

/** One draw call for every particle: confetti, dust, stars, hearts, wind, pop shards. */
export class Particles {
  readonly points: THREE.Points;
  private n = 0;
  private pos: Float32Array; private col: Float32Array; private size: Float32Array;
  private alpha: Float32Array; private shape: Float32Array; private spin: Float32Array;
  private vel: Float32Array; private life: Float32Array; private maxLife: Float32Array;
  private base: Float32Array; private grav: Float32Array; private drag: Float32Array; private spinV: Float32Array;
  private geo: THREE.BufferGeometry;
  private tmp = new THREE.Color();
  floorY = 0;

  constructor(readonly cap = 4000) {
    this.pos = new Float32Array(cap * 3); this.col = new Float32Array(cap * 3);
    this.size = new Float32Array(cap); this.alpha = new Float32Array(cap); this.shape = new Float32Array(cap);
    this.spin = new Float32Array(cap); this.vel = new Float32Array(cap * 3); this.life = new Float32Array(cap);
    this.maxLife = new Float32Array(cap); this.base = new Float32Array(cap); this.grav = new Float32Array(cap);
    this.drag = new Float32Array(cap); this.spinV = new Float32Array(cap);
    this.geo = new THREE.BufferGeometry();
    const attr = (name: string, arr: Float32Array, sz: number) => {
      const a = new THREE.BufferAttribute(arr, sz); a.setUsage(THREE.DynamicDrawUsage); this.geo.setAttribute(name, a);
    };
    attr('position', this.pos, 3); attr('aColor', this.col, 3); attr('aSize', this.size, 1);
    attr('aAlpha', this.alpha, 1); attr('aShape', this.shape, 1); attr('aSpin', this.spin, 1);
    const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
  }

  emit(b: Burst) {
    const dir = b.dir;
    for (let k = 0; k < b.count; k++) {
      if (this.n >= this.cap) return;
      const i = this.n++;
      this.pos[i * 3] = b.pos.x; this.pos[i * 3 + 1] = b.pos.y; this.pos[i * 3 + 2] = b.pos.z;
      const sp = rand(...(b.speed ?? [1, 4]));
      let vx: number, vy: number, vz: number;
      if (dir) {
        const s = b.spread ?? 0.4;
        vx = dir.x + rand(-s, s); vy = dir.y + rand(-s, s); vz = dir.z + rand(-s, s);
        const l = Math.hypot(vx, vy, vz) || 1; vx /= l; vy /= l; vz /= l;
      } else {
        const th = rand(0, Math.PI * 2), ph = Math.acos(rand(-1, 1));
        vx = Math.sin(ph) * Math.cos(th); vy = Math.abs(Math.cos(ph)) * 0.6 + 0.4; vz = Math.sin(ph) * Math.sin(th);
      }
      this.vel[i * 3] = vx * sp; this.vel[i * 3 + 1] = vy * sp + (b.up ?? 0); this.vel[i * 3 + 2] = vz * sp;
      this.tmp.set(b.colors[k % b.colors.length]);
      this.col[i * 3] = this.tmp.r; this.col[i * 3 + 1] = this.tmp.g; this.col[i * 3 + 2] = this.tmp.b;
      this.base[i] = rand(...(b.size ?? [0.05, 0.12]));
      this.size[i] = this.base[i];
      const l = rand(...(b.life ?? [0.8, 1.6]));
      this.life[i] = l; this.maxLife[i] = l;
      this.grav[i] = b.gravity ?? -9; this.drag[i] = b.drag ?? 1.2;
      this.shape[i] = b.shape ?? 0; this.spin[i] = rand(0, 6.28); this.spinV[i] = rand(-8, 8);
      this.alpha[i] = 1;
    }
  }

  update(dt: number) {
    let i = 0;
    while (i < this.n) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.kill(i); continue; }
      const d = Math.exp(-this.drag[i] * dt);
      this.vel[i * 3] *= d; this.vel[i * 3 + 2] *= d;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * d + this.grav[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      if (this.pos[i * 3 + 1] < this.floorY + 0.01) { this.pos[i * 3 + 1] = this.floorY + 0.01; this.vel[i * 3 + 1] *= -0.3; this.vel[i * 3] *= 0.7; this.vel[i * 3 + 2] *= 0.7; }
      const t = this.life[i] / this.maxLife[i];
      this.alpha[i] = Math.min(1, t * 3);
      this.size[i] = this.base[i] * (0.6 + 0.4 * Math.min(1, t * 2));
      this.spin[i] += this.spinV[i] * dt;
      i++;
    }
    this.geo.setDrawRange(0, this.n);
    for (const name of ['position', 'aColor', 'aSize', 'aAlpha', 'aShape', 'aSpin']) (this.geo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
  }

  private kill(i: number) {
    const j = --this.n;
    if (i === j) return;
    const c3 = (a: Float32Array) => { a[i * 3] = a[j * 3]; a[i * 3 + 1] = a[j * 3 + 1]; a[i * 3 + 2] = a[j * 3 + 2]; };
    c3(this.pos); c3(this.col); c3(this.vel);
    for (const a of [this.size, this.alpha, this.shape, this.spin, this.life, this.maxLife, this.base, this.grav, this.drag, this.spinV]) a[i] = a[j];
  }

  get count() { return this.n; }
}

export const CONFETTI = ['#ff4d8b', '#b8a4ed', '#ffb084', '#e8b94a', '#a4d4c5', '#ff6b5a', '#ffffff'];
