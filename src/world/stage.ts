import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Viewport } from './viewport';

const COMPOSITE_VERT = /* glsl */`
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// One pass puts everything together so virtual and real share the same "camera":
// live video (+ inpainted patches where real objects got up) → 3D scene (tone-mapped) →
// your hands in front (occlusion) → sensor grain + vignette over all of it.
const COMPOSITE_FRAG = /* glsl */`
uniform sampler2D tScene; uniform sampler2D tBg; uniform sampler2D tHole; uniform sampler2D tOcc;
uniform vec2 uHoleRes; uniform vec2 uBgRes;
uniform vec2 uRawA; uniform vec2 uRawB; uniform float uHasBg; uniform float uShowScene;
uniform float uTime; uniform float uGrain; uniform vec2 uRes; uniform float uExposure;
uniform float uSlow; uniform float uFlash; uniform sampler2D tLevel; uniform float uLevel;
varying vec2 vUv;
vec3 neutral(vec3 color){
  const float startCompression = 0.8 - 0.04; const float desaturation = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) return color;
  const float d = 1.0 - startCompression;
  float newPeak = 1.0 - d * d / (peak + d - startCompression);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}
vec3 toSRGB(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
void main(){
  vec2 raw = vec2(uRawA.x + uRawB.x * vUv.x, uRawA.y + uRawB.y * (1.0 - vUv.y));
  vec2 tuv = vec2(raw.x, 1.0 - raw.y);
  vec3 bg = vec3(0.92, 0.9, 0.84);
  if (uHasBg > 0.5) {
    bg = texture2D(tBg, tuv).rgb;
    if (uSlow > 0.01) {
      // bullet time: lens fringing on the real world
      vec2 off = (tuv - 0.5) * 0.012 * uSlow;
      bg.r = texture2D(tBg, tuv + off).r;
      bg.b = texture2D(tBg, tuv - off).b;
    }
    // Live inpainting: where a real object got up and left, mirror the *current* video across the
    // footprint's edges (distances stored per texel), so the spot follows lighting and passers-by.
    vec4 hd = texture2D(tHole, tuv) * 255.0; // left, right, up, down (hole texels)
    if (hd.r + hd.g > 0.5) {
      vec2 px = 1.0 / uHoleRes;
      vec2 jit = vec2(0.0, 1.0) / uBgRes;
      // mirror across the left/right edges at a few depths (blurs away texture repetition)
      vec3 l = vec3(0.0), r = vec3(0.0);
      for (int k = 0; k < 3; k++) {
        float o = 1.5 + float(k) * 2.5;
        l += texture2D(tBg, tuv + vec2(-(2.0 * hd.r + o), 0.0) * px + jit * float(k - 1)).rgb;
        r += texture2D(tBg, tuv + vec2(2.0 * hd.g + o, 0.0) * px - jit * float(k - 1)).rgb;
      }
      vec3 u = texture2D(tBg, tuv + vec2(0.0, 2.0 * hd.b + 1.5) * px).rgb;
      vec3 d = texture2D(tBg, tuv + vec2(0.0, -(2.0 * hd.a + 1.5)) * px).rgb;
      float wl = hd.g / (hd.r + hd.g);
      vec3 horiz = (l * wl + r * (1.0 - wl)) / 3.0;
      float wu = hd.a / max(1.0, hd.b + hd.a);
      vec3 vert = u * wu + d * (1.0 - wu);
      // horizontal mirroring keeps table/wall seams straight; vertical only helps very wide spans
      float span = hd.r + hd.g, vspan = hd.b + hd.a;
      float hv = clamp((span - vspan) / max(1.0, span + vspan), 0.0, 0.3);
      vec3 fill = mix(horiz, vert, hv);
      float edge = clamp(min(min(hd.r, hd.g), min(hd.b, hd.a)) / 3.0, 0.0, 1.0);
      float occH = texture2D(tOcc, vUv).r; // a hand passing in front shows the live video
      bg = mix(bg, fill, edge * (1.0 - occH));
    }
  }
  vec3 col = bg;
  if (uLevel > 0.5) { vec4 lv = texture2D(tLevel, vUv); col = mix(col, lv.rgb / max(lv.a, 0.001), lv.a); }
  vec3 base = col;
  if (uShowScene > 0.5) {
    vec4 s = texture2D(tScene, vUv);
    vec3 lin = s.a > 0.0001 ? s.rgb / s.a : vec3(0.0);
    vec3 mapped = toSRGB(neutral(lin * uExposure));
    float occ = texture2D(tOcc, vUv).r;
    float a = clamp(s.a, 0.0, 1.0) * (1.0 - occ);
    col = mix(base, mapped, a);
  }
  float n = hash(vUv * uRes + fract(uTime * 7.13) * 91.7) - 0.5;
  col += n * uGrain;
  if (uSlow > 0.01) {
    float l = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, vec3(l) * vec3(1.02, 1.0, 1.06), uSlow * 0.5);
    col = (col - 0.5) * (1.0 + 0.18 * uSlow) + 0.5;
  }
  vec2 q = vUv - 0.5;
  col *= 1.0 - dot(q, q) * (0.22 + 0.9 * uSlow);
  col += uFlash;
  gl_FragColor = vec4(col, 1.0);
}`;

/**
 * Three.js stage. The camera looks straight ahead so the z = 0 plane maps linearly to the
 * screen; the floor height (`floorY`) is calibrated from where real objects stood.
 */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly halfH = 3.2;
  halfW = 5.7;
  readonly halfDepth = 2.2;
  floorY = 0;
  readonly floor: THREE.Mesh;
  private ray = new THREE.Raycaster();
  private plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private v = new THREE.Vector3();
  width = 1; height = 1;

  private rt: THREE.WebGLRenderTarget;
  private compScene = new THREE.Scene();
  private compCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private comp: THREE.ShaderMaterial;
  private bgTex: THREE.Texture | null = null;
  /** Live-inpainting hole map (left/right/up/down distances), half the frame's resolution. */
  holeData = new Uint8Array(4 * 4 * 4);
  holeTex: THREE.DataTexture;
  holeW = 4; holeH = 4;
  readonly holeScale = 0.5;
  readonly occCanvas = document.createElement('canvas');
  readonly occTex: THREE.CanvasTexture;
  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private envCanvas = document.createElement('canvas');
  private lightCanvas = document.createElement('canvas');
  private envT = 0;
  /** Exposure tracks the camera's brightness so virtual objects sit in the same light. */
  exposure = 1;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping;

    const fov = 40;
    const dist = this.halfH / Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const camY = 0.74 * this.halfH;
    this.camera = new THREE.PerspectiveCamera(fov, 16 / 9, 0.1, 100);
    this.camera.position.set(0, camY, dist);
    this.camera.lookAt(0, camY, 0);

    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.6;

    this.hemi = new THREE.HemisphereLight(0xfffaf0, 0x8a7a6a, 0.5);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.8);
    this.sun.position.set(2.5, 9, 6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -9; sc.right = 9; sc.top = 9; sc.bottom = -9; sc.near = 1; sc.far = 30;
    this.sun.shadow.radius = 8;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.sun, this.sun.target);

    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 30), new THREE.ShadowMaterial({ opacity: 0.38 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    this.rt = new THREE.WebGLRenderTarget(4, 4, { samples: 4, type: THREE.HalfFloatType });
    this.holeTex = new THREE.DataTexture(this.holeData, 4, 4, THREE.RGBAFormat);
    this.holeTex.magFilter = THREE.NearestFilter; this.holeTex.minFilter = THREE.NearestFilter;
    this.holeTex.needsUpdate = true;
    this.occCanvas.width = 4; this.occCanvas.height = 4;
    this.occTex = new THREE.CanvasTexture(this.occCanvas);
    this.comp = new THREE.ShaderMaterial({
      vertexShader: COMPOSITE_VERT, fragmentShader: COMPOSITE_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        tScene: { value: this.rt.texture }, tBg: { value: null }, tHole: { value: this.holeTex }, tOcc: { value: this.occTex },
        uHoleRes: { value: new THREE.Vector2(4, 4) }, uBgRes: { value: new THREE.Vector2(1280, 720) },
        uRawA: { value: new THREE.Vector2() }, uRawB: { value: new THREE.Vector2(1, 1) }, uHasBg: { value: 0 }, uShowScene: { value: 1 },
        uTime: { value: 0 }, uGrain: { value: 0.035 }, uRes: { value: new THREE.Vector2(1, 1) }, uExposure: { value: 1 },
        uSlow: { value: 0 }, uFlash: { value: 0 }, tLevel: { value: null }, uLevel: { value: 0 },
      },
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    tri.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    const quad = new THREE.Mesh(tri, this.comp);
    quad.frustumCulled = false;
    this.compScene.add(quad);
    this.envCanvas.width = 128; this.envCanvas.height = 64;
    this.lightCanvas.width = 16; this.lightCanvas.height = 9;
  }

  /** Camera (or demo) frame as the background; patches live in the same raw pixel space. */
  setSource(el: HTMLVideoElement | HTMLCanvasElement, w: number, h: number) {
    this.bgTex?.dispose();
    this.bgTex = el instanceof HTMLVideoElement ? new THREE.VideoTexture(el) : new THREE.CanvasTexture(el);
    this.bgTex.colorSpace = THREE.NoColorSpace; // composite works in display (sRGB) space
    this.bgTex.minFilter = THREE.LinearFilter;
    this.bgTex.generateMipmaps = false;
    this.comp.uniforms.tBg.value = this.bgTex;
    this.comp.uniforms.uHasBg.value = 1;
    this.comp.uniforms.uBgRes.value.set(w, h);
    this.holeW = Math.round(w * this.holeScale); this.holeH = Math.round(h * this.holeScale);
    this.holeData = new Uint8Array(this.holeW * this.holeH * 4);
    this.holeTex.dispose();
    this.holeTex = new THREE.DataTexture(this.holeData, this.holeW, this.holeH, THREE.RGBAFormat);
    this.holeTex.magFilter = THREE.NearestFilter; this.holeTex.minFilter = THREE.NearestFilter;
    this.holeTex.needsUpdate = true;
    this.comp.uniforms.tHole.value = this.holeTex;
    this.comp.uniforms.uHoleRes.value.set(this.holeW, this.holeH);
  }

  /** Rebuild the hole map from footprints given in hole-texel coords (top-down rows). */
  setHoles(maps: { x0: number; y0: number; w: number; h: number; data: Uint8Array }[]) {
    const D = this.holeData, W = this.holeW, H = this.holeH;
    D.fill(0);
    for (const m of maps) {
      for (let y = 0; y < m.h; y++) {
        const ty = H - 1 - (m.y0 + y); // DataTexture rows run bottom-up
        if (ty < 0 || ty >= H) continue;
        for (let x = 0; x < m.w; x++) {
          const tx = m.x0 + x;
          if (tx < 0 || tx >= W) continue;
          const s = (y * m.w + x) * 4;
          if (!m.data[s] && !m.data[s + 1]) continue;
          D.set(m.data.subarray(s, s + 4), (ty * W + tx) * 4);
        }
      }
    }
    this.holeTex.needsUpdate = true;
  }

  /** Background canvas sources need re-uploading when they change. */
  markBgDirty() { if (this.bgTex && !(this.bgTex instanceof THREE.VideoTexture)) this.bgTex.needsUpdate = true; }

  resize(w: number, h: number, vp?: Viewport) {
    this.width = w; this.height = h;
    this.renderer.setSize(w, h, false);
    const pr = this.renderer.getPixelRatio();
    this.rt.setSize(Math.round(w * pr), Math.round(h * pr));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.halfW = this.halfH * this.camera.aspect;
    this.comp.uniforms.uRes.value.set(w * pr, h * pr);
    this.occCanvas.width = Math.max(4, Math.round(w / 4)); this.occCanvas.height = Math.max(4, Math.round(h / 4));
    if (vp) {
      const s = vp.scale;
      this.comp.uniforms.uRawA.value.set(1 + vp.ox / (vp.vw * s), -vp.oy / (vp.vh * s));
      this.comp.uniforms.uRawB.value.set(-w / (vp.vw * s), h / (vp.vh * s));
    }
  }

  setFloor(y: number) {
    this.floorY = y;
    this.floor.position.y = y;
  }

  /**
   * Light from the camera: hemisphere colours from the top/bottom of the frame, exposure
   * from its brightness, and (every couple of seconds) a blurred environment map built from
   * the frame so glossy creatures reflect the real room.
   */
  updateLighting(src: CanvasImageSource, dt: number) {
    const g = this.lightCanvas.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(src, 0, 0, 16, 9);
    const d = g.getImageData(0, 0, 16, 9).data;
    const avg = (y0: number, y1: number) => {
      let r = 0, gg = 0, b = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = 0; x < 16; x++) { const i = (y * 16 + x) * 4; r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
      return new THREE.Color().setRGB(r / n / 255, gg / n / 255, b / n / 255, THREE.SRGBColorSpace);
    };
    const top = avg(0, 4), bottom = avg(5, 9);
    const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const k = 1 - Math.exp(-2 * dt);
    this.hemi.color.lerp(top.clone().multiplyScalar(1 / Math.max(0.05, lum(top)) * 0.9), k);
    this.hemi.groundColor.lerp(bottom.clone().multiplyScalar(1 / Math.max(0.05, lum(bottom)) * 0.6), k);
    const sceneLum = (lum(top) + lum(bottom)) / 2;
    const targetExp = THREE.MathUtils.clamp(0.55 + sceneLum * 1.6, 0.6, 1.35);
    this.exposure += (targetExp - this.exposure) * k;
    this.comp.uniforms.uExposure.value = this.exposure;
    this.sun.color.lerp(top.clone().lerp(new THREE.Color(1, 1, 1), 0.6), k);

    this.envT -= dt;
    if (this.envT <= 0) {
      this.envT = 2.5;
      const e = this.envCanvas.getContext('2d')!;
      e.filter = 'blur(4px)';
      // front half: what the camera sees (mirrored, it is behind the viewer of a mirror);
      // back half: the same, flipped, so there are no black reflections.
      e.save(); e.scale(-1, 1); e.drawImage(src, -64, 0, 64, 64); e.restore();
      e.drawImage(src, 64, 0, 64, 64);
      e.filter = 'none';
      const tex = new THREE.CanvasTexture(this.envCanvas);
      tex.mapping = THREE.EquirectangularReflectionMapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      const rt = this.pmrem.fromEquirectangular(tex);
      tex.dispose();
      this.envRT?.dispose();
      this.envRT = rt;
      this.scene.environment = rt.texture;
    }
  }

  /** Display px → point on the plane z = planeZ. */
  screenToWorld(px: number, py: number, planeZ = 0, out = new THREE.Vector3()): THREE.Vector3 {
    const ndc = new THREE.Vector2((px / this.width) * 2 - 1, -(py / this.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    this.plane.constant = -planeZ;
    this.ray.ray.intersectPlane(this.plane, out);
    return out;
  }

  worldToScreen(p: THREE.Vector3): { x: number; y: number } {
    this.v.copy(p).project(this.camera);
    return { x: (this.v.x * 0.5 + 0.5) * this.width, y: (-this.v.y * 0.5 + 0.5) * this.height };
  }

  unitsPerPx(z = 0): number {
    const d = this.camera.position.z - z;
    const h = 2 * d * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    return h / this.height;
  }

  /** Bullet-time look (0..1) and a white impact flash (0..1). */
  setFx(slow: number, flash: number) {
    this.comp.uniforms.uSlow.value = slow;
    this.comp.uniforms.uFlash.value = flash;
  }

  /** A 2D layer between the video and the 3D (the body-mode level). */
  readonly level = document.createElement('canvas');
  private levelTex: THREE.CanvasTexture | null = null;
  /** Level canvas cleared and scaled to display px, ready to draw on. */
  beginLevel(): CanvasRenderingContext2D {
    const k = 0.75, w = Math.max(2, Math.round(this.width * k)), h = Math.max(2, Math.round(this.height * k));
    if (this.level.width !== w || this.level.height !== h) { this.level.width = w; this.level.height = h; this.levelTex?.dispose(); this.levelTex = null; }
    const g = this.level.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, w, h); g.setTransform(k, 0, 0, k, 0, 0);
    return g;
  }

  /** Body mode: video, level, then a 3D scene of its own. */
  renderLevel(time: number, scene: THREE.Scene) {
    if (!this.levelTex) { this.levelTex = new THREE.CanvasTexture(this.level); this.levelTex.premultiplyAlpha = true; this.levelTex.generateMipmaps = false; this.levelTex.minFilter = THREE.LinearFilter; this.levelTex.colorSpace = THREE.NoColorSpace; }
    this.levelTex.needsUpdate = true;
    const u = this.comp.uniforms;
    u.tLevel.value = this.levelTex; u.uLevel.value = 1; u.uShowScene.value = 1; u.uTime.value = time;
    this.renderer.setRenderTarget(this.rt); this.renderer.setClearColor(0x000000, 0); this.renderer.clear();
    this.renderer.render(scene, this.camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.compScene, this.compCam);
    u.uLevel.value = 0;
  }

  render(time: number, showScene = true) {
    this.comp.uniforms.uTime.value = time;
    this.comp.uniforms.uShowScene.value = showScene ? 1 : 0;
    if (showScene) {
      this.renderer.setRenderTarget(this.rt);
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
    }
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.compScene, this.compCam);
  }
}
