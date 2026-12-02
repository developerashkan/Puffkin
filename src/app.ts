import * as THREE from 'three';
import { BlowMic } from './audio/mic';
import { Sfx } from './audio/sfx';
import { Creature, type CreatureHooks } from './creature/creature';
import type { Hobby } from './creature/identity';
import { specFromPayload, specFromStroke, type BuildResult } from './creature/factory';
import type { HoleMap, RawToWorld } from './vision/buildCore';
import { Recorder } from './fx/recorder';
import { BladeSystem, sweptHitsCircle, type Swing } from './fx/blade';
import { Shatter } from './fx/shatter';
import { sliceBody } from './fx/slice';
import { Society } from './society/society';
import { Ollama } from './voice/llm';
import { Listener } from './voice/listen';
import { Voices } from './voice/tts';
import { BONES, convexHull } from './input/gestures';
import { HandManager, type Hand } from './input/hands';
import { SimHands } from './input/sim';
import { CameraSource, SimSource, type FrameSource } from './input/source';
import { makeHand } from './input/virtualHand';
import { BodyMode } from './modes/body';
import { Crowd } from './mini/crowd';
import { PuffMode } from './modes/puff';
import { Hud, type Mode } from './ui/hud';
import { getLang, setLang, t as tr } from './ui/i18n';
import { Overlay } from './ui/overlay';
import { pick, rand, type V2 } from './util/math';
import { VisionClient } from './vision/client';
import { Interaction } from './world/interaction';
import { CONFETTI, Particles } from './world/particles';
import { Physics } from './world/physics';
import { Stage } from './world/stage';
import { Viewport } from './world/viewport';

const MAX_CREATURES = 8;
const POINTER_SLOT = 7;

export class App {
  stage: Stage;
  overlay: Overlay;
  particles = new Particles();
  physics!: Physics;
  vision = new VisionClient();
  llm = new Ollama();
  voices = new Voices();
  listener = new Listener();
  society!: Society;
  hands = new HandManager();
  vp = new Viewport();
  mic = new BlowMic();
  sfx: Sfx;
  recorder = new Recorder();
  interaction: Interaction;
  puff: PuffMode;
  body: BodyMode;
  hud: Hud;
  source!: FrameSource;
  sim?: SimHands;
  creatures: Creature[] = [];
  mode: Mode = 'object';
  blow = 0;
  time = 0;
  running = false;
  fps = 0;
  private last = 0;
  private lastFrame = -1;
  private keyBlow = false;
  private btnBlow = false;
  simBlow = 0;
  private flash = 0;
  private tags = new Map<Creature, number>();
  private stepSoundT = 0;
  private pointer = { x: 0, y: 0, down: false, grabbing: false, hist: [] as { t: number; p: V2 }[] };
  private pointerHand: Hand | null = null;
  private personT = 0;
  private personCanvas = document.createElement('canvas');
  private hintFlip = 0;
  private soundOn = true;
  private bgHolder: HTMLElement;
  /** Set when a vision step throws, for diagnostics. */
  lastError = '';

  constructor(private dom: { bg: HTMLElement; gl: HTMLCanvasElement; ov: HTMLCanvasElement; ui: HTMLElement; app: HTMLElement }) {
    this.bgHolder = dom.bg;
    this.stage = new Stage(dom.gl);
    this.stage.scene.add(this.particles.points);
    this.overlay = new Overlay(dom.ov);
    this.sfx = new Sfx();
    this.personCanvas.width = 256; this.personCanvas.height = 144;
    this.interaction = new Interaction(this.stage, {
      onGrab: () => this.sfx.squeak(),
      onThrow: (_c, v) => this.sfx.whoosh(v),
      onPoke: (_c, at) => this.particles.emit({ pos: at, count: 10, colors: ['#ffffff', '#e8b94a'], speed: [1, 3], size: [0.04, 0.08], life: [0.3, 0.6], shape: 2, gravity: -2 }),
      onPet: (c) => {
        this.sfx.chirp(c.bodySize, 'happy');
        c.cheer(0.25);
        const top = c.root.position.clone(); top.y += c.bodySize * 0.6;
        this.particles.emit({ pos: top, count: 6, colors: ['#ff4d8b', '#ff6b5a'], speed: [0.5, 1.5], up: 1.5, size: [0.12, 0.2], life: [0.9, 1.4], shape: 3, gravity: 1.5, drag: 2 });
      },
      onPop: (c) => this.pop(c),
    });
    this.puff = new PuffMode({
      cutAt: (p) => this.cutAt(p),
      strokeToSpec: (s) => specFromStroke(s, this.stage),
      spawnSticker: (r) => this.spawnSticker(r),
      awaken: (c) => this.awaken(c),
      discard: (c) => this.remove(c),
      fail: (reason) => this.hud.toast(reason === 'too-small' ? tr('failSmall') : reason === 'too-big' ? tr('failBig') : tr('failNothing')),
      isOverCreature: (p) => this.creatureAt(p) !== null,
      inflateSound: (l, b) => this.sfx.inflating(l, b),
      stopInflateSound: () => this.sfx.stopInflating(),
    });
    this.body = new BodyMode(this.sfx);
    this.hud = new Hud(dom.ui, {
      start: (k) => void this.start(k),
      mode: (m) => this.setMode(m),
      blow: (d) => { this.btnBlow = d; this.sfx.resume(); },
      cancel: () => this.puff.cancel(),
      mic: () => void this.toggleMic(),
      sound: () => { this.soundOn = !this.soundOn; this.sfx.setMuted(!this.soundOn); this.hud.setSound(this.soundOn); },
      rec: () => void this.toggleRec(),
      clear: () => {
        // reset the scene: creatures pop, broken real objects come back, shards vanish
        for (const c of [...this.creatures]) this.pop(c);
        this.brokenHoles = []; this.redrawHoles();
        this.shatter?.clear();
        this.society?.clear();
      },
      talk: (d) => void this.talk(d),
      lang: () => { setLang(getLang() === 'fa' ? 'en' : 'fa'); this.hud.rebuild(); this.hud.setMode(this.mode); if (this.running) this.hud.hideStart(); },
    });
    this.hud.setMode('object');
    this.bindInput();
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  // ---------------- startup ----------------

  async start(kind: 'camera' | 'demo') {
    if (this.running) return;
    this.sfx.resume();
    this.hud.hideStart();
    this.hud.loading(true);
    if (kind === 'camera') {
      try { this.source = await CameraSource.open(); }
      catch (e) { console.warn(e); this.hud.toast(tr('camError'), 3.5); this.source = new SimSource(); }
    } else this.source = new SimSource();
    if (this.source.kind === 'sim') {
      this.sim = new SimHands();
      this.sim.attach(this.dom.app);
    }
    const el = this.source.el;
    el.classList.add('bg-media'); // kept in the DOM so video keeps decoding; drawn by the GL composite
    this.bgHolder.append(el);
    this.physics = await Physics.create();
    this.resize();
    this.stage.setSource(el, this.source.width, this.source.height);
    this.setupBlades();
    this.society = new Society(this.stage, this.physics, this.llm, this.voices);
    this.society.onSay = (c) => this.sfx.chirp(c.bodySize, 'hello');
    this.society.onBabble = (c, s) => this.sfx.babble(c.bodySize, s);
    this.society.lang = this.llm.lang = getLang();
    void this.llm.detect(new URLSearchParams(location.search).get('llm'));
    void this.listener.init().catch(() => {});
    // the creatures' Persian voice (neural, on-device)
    this.voices.ctx = this.sfx.ctx; this.voices.out = this.sfx.voiceOut;
    void this.voices.initPiper().catch(() => {});
    this.listener.onAutoStop = () => void this.talk(false);
    // every model loads and warms up inside the vision worker: the page never freezes for it
    const cam = this.source.kind === 'camera';
    await this.vision.init({ hands: cam, person: cam, face: false }).catch((e) => { this.lastError = String(e); });
    if (this.useDepth) void this.vision.warmDepth().catch(() => {});
    if (cam) void this.toggleMic();
    await this.prewarmShaders();
    this.hud.loading(false);
    this.running = true;
    this.last = performance.now() / 1000;
    requestAnimationFrame((t) => this.frame(t));
  }

  private async toggleMic() {
    if (this.mic.enabled) return;
    const ok = await this.mic.start(this.sfx.ctx);
    this.hud.setMic(ok);
    if (!ok) this.hud.toast(tr('micOff'));
  }

  private async toggleRec() {
    if (this.recorder.recording) {
      const blob = await this.recorder.stop();
      this.hud.setRecording(false);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `puffkin-${Date.now()}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      this.hud.toast(tr('saving'));
    } else this.recorder.start();
  }

  setMode(m: Mode) {
    if (m === this.mode) return;
    this.puff.cancel();
    this.mode = m;
    this.hud.setMode(m);
    if (m === 'body') {
      this.interaction.enabled = false;
      this.body.enter(this.stage.width, this.stage.height, this.creatures.filter((c) => c.alive).map((c) => c.spec.thumb));
      if (this.source?.kind === 'camera') void this.vision.want({ hands: true, person: true, face: false, mesh: true });
      else { void this.vision.want({ hands: false, person: false, face: false, mesh: true }); this.crowd.enterDemo(); }
    } else {
      this.interaction.enabled = true;
      this.puff.setSub(m);
    }
  }

  private resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.vp.set(w, h, this.source?.width ?? 1280, this.source?.height ?? 720);
    this.stage.resize(w, h, this.vp);
    this.overlay.resize(w, h);
    if (this.physics) this.physics.buildBounds(this.stage);
    if (this.mode === 'body') this.body.resize(w, h, this.creatures.map((c) => c.spec.thumb));
  }

  // ---------------- input ----------------

  private bindInput() {
    const app = this.dom.app;
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') { this.keyBlow = true; this.sfx.resume(); e.preventDefault(); }
      if (e.key === '1') this.setMode('object');
      if (e.key === '2') this.setMode('draw');
      if (e.key === '3') this.setMode('body');
      if (e.key === 'Escape') this.puff.cancel();
      if ((e.key === 't' || e.key === 'T') && !e.repeat && !this.sim) void this.talk(true);
    });
    window.addEventListener('keyup', (e) => { if (e.code === 'Space') this.keyBlow = false; if ((e.key === 't' || e.key === 'T') && !this.sim) void this.talk(false); });
    app.addEventListener('pointerdown', (e) => {
      if (!this.running || this.sim) return;
      this.sfx.resume();
      const p = { x: e.clientX, y: e.clientY };
      this.pointer.down = true; this.pointer.x = p.x; this.pointer.y = p.y; this.pointer.hist = [];
      this.pointer.grabbing = this.creatureAt(p) !== null;
      if (this.pointer.grabbing || this.mode === 'body') return;
      if (this.mode === 'object') void this.puff.clickAt(p);
      else this.puff.pointerStroke('down', p);
    });
    app.addEventListener('pointermove', (e) => {
      this.pointer.x = e.clientX; this.pointer.y = e.clientY;
      if (this.pointer.down && !this.pointer.grabbing && this.mode === 'draw') this.puff.pointerStroke('move', { x: e.clientX, y: e.clientY });
    });
    window.addEventListener('pointerup', (e) => {
      if (!this.pointer.down) return;
      this.pointer.down = false;
      if (!this.pointer.grabbing && this.mode === 'draw') this.puff.pointerStroke('up', { x: e.clientX, y: e.clientY });
      this.pointer.grabbing = false;
    });
  }

  /** Mouse/touch as a pseudo-hand so creatures can be grabbed and thrown without a camera. */
  private updatePointerHand(t: number) {
    const p = this.pointer;
    const pos = { x: p.x, y: p.y };
    p.hist.push({ t, p: pos });
    while (p.hist.length > 2 && t - p.hist[0].t > 0.1) p.hist.shift();
    const h0 = p.hist[0];
    const vel = t - h0.t > 1e-3 ? { x: (pos.x - h0.p.x) / (t - h0.t), y: (pos.y - h0.p.y) / (t - h0.t) } : { x: 0, y: 0 };
    const pinching = p.down && p.grabbing;
    const prev = this.pointerHand;
    if (!pinching && !prev?.pinching) { this.pointerHand = null; return; }
    this.pointerHand = {
      slot: POINTER_SLOT, lm: makeHand('pinch', pos.x, pos.y, 60), pose: pinching ? 'pinch' : 'none', stablePose: pinching ? 'pinch' : 'none',
      poseAge: 1, pinching, justPinched: pinching && !prev?.pinching, justReleased: !pinching && !!prev?.pinching,
      pinch: pos, tip: pos, aim: pos, palm: pos, size: 60, vel, palmVel: vel, age: 1, lost: 0,
    };
  }

  creatureAt(p: V2): Creature | null {
    for (const c of this.creatures) {
      if (!c.alive) continue;
      const s = c.screenCircle(this.stage);
      if (Math.hypot(s.x - p.x, s.y - p.y) < s.r * 1.1) return c;
    }
    return null;
  }

  // ---------------- creation ----------------

  /** raw camera px → world (z = 0): linear, because the virtual camera looks straight ahead */
  rawToWorld(): RawToWorld {
    const W = this.source.width, H = this.source.height;
    const d0 = this.vp.toDisplay(0, 0), d1 = this.vp.toDisplay(1, 1);
    const w0 = this.stage.screenToWorld(d0.x, d0.y, 0), w1 = this.stage.screenToWorld(d1.x, d1.y, 0);
    return { ax: (w1.x - w0.x) / W, bx: w0.x, ay: (w1.y - w0.y) / H, by: w0.y };
  }

  useDepth = true;

  /** Cut out the object under a display point. All the heavy work happens in the vision worker. */
  async cutAt(p: V2): Promise<BuildResult> {
    const raw = this.vp.toRaw(p.x, p.y);
    if (raw.x < 0 || raw.x > 1 || raw.y < 0 || raw.y > 1) return { ok: false, reason: 'nothing' };
    // simulated hands are not in the image, so they can't be holding anything
    const hands = this.source.kind === 'camera'
      ? this.hands.hands.map((h) => ({ lm: h.lm.map((q) => this.vp.toRaw(q.x, q.y)), pointing: h.stablePose === 'point' }))
      : [];
    try {
      const payload = await this.vision.build(this.source.el, raw, hands, this.rawToWorld(), this.stage.holeScale, this.useDepth);
      return specFromPayload(payload);
    } catch (e) {
      this.lastError = String(e);
      return { ok: false, reason: 'nothing' };
    }
  }

  /** Compile the creature shaders once at start, so the first creature doesn't hitch. */
  private async prewarmShaders() {
    try {
      const r = specFromStroke(Array.from({ length: 40 }, (_, i) => ({ x: 300 + Math.cos(i / 6.37) * 80, y: 300 + Math.sin(i / 6.37) * 80 })), this.stage);
      if (!r.ok) return;
      const c = new Creature(r.spec, this.hooks);
      c.inflate = 1; c.limbs.visible = true;
      this.stage.scene.add(c.root, c.world);
      await this.stage.renderer.compileAsync(this.stage.scene, this.stage.camera);
      this.stage.render(0, true);
      c.root.removeFromParent(); c.world.removeFromParent();
    } catch (e) { this.lastError = String(e); }
  }
  private hooks: CreatureHooks = {
    onLand: (c, v) => {
      if (v > 9) this.sfx.boing(c.bodySize); else this.sfx.thud(v);
      const foot = c.root.position.clone(); foot.y = 0.05;
      this.particles.emit({ pos: foot, count: Math.min(24, Math.round(v * 2)), colors: ['#ebe6d6', '#fffaf0'], speed: [0.5, v * 0.25], up: 0.5, size: [0.05, 0.12], life: [0.4, 0.8], gravity: -3, drag: 3 });
    },
    onChirp: (c, mood) => this.sfx.chirp(c.bodySize, mood),
    onMood: (c, kind) => {
      const top = c.root.position.clone(); top.y += c.bodySize * 0.6;
      if (kind === 'angry') this.particles.emit({ pos: top, count: 7, colors: ['#ffffff', '#eeeeee'], speed: [0.4, 1.2], up: 1.6, size: [0.1, 0.18], life: [0.6, 1.1], gravity: 1.2, drag: 2.5 });
      else this.particles.emit({ pos: top, count: 7, colors: ['#ff4d8b', '#ff6b5a'], speed: [0.5, 1.5], up: 1.5, size: [0.12, 0.2], life: [0.9, 1.4], shape: 3, gravity: 1.5, drag: 2 });
      if (kind === 'happy' && this.society) this.society.event('the human gently helped you up', 'آدم با مهربانی بلندت کرد', c);
      if (kind === 'angry' && this.society) this.society.event('the human hit you and you crashed into something', 'آدم زدت و محکم به چیزی خوردی', c);
    },
    onStep: () => { if (this.stepSoundT <= 0) { this.sfx.step(); this.stepSoundT = 0.08; } },
    onHobby: (c, h, beat) => this.hobbyFx(c, h, beat),
  };

  /** Sounds and little effects for the creatures' pastimes. */
  private hobbyFx(c: Creature, h: Hobby, beat: number) {
    const top = c.root.position.clone(); top.y += c.bodySize * 0.55;
    const s = c.bodySize;
    switch (h) {
      case 'sip':
        if (beat === 1) this.sfx.slurp();
        if (beat >= 1) this.particles.emit({ pos: top, count: 5, colors: ['#ffffff', '#f2efe8'], speed: [0.2, 0.5], up: 1.2, size: [0.08, 0.16], life: [1.0, 1.6], gravity: 0.8, drag: 2.5 });
        break;
      case 'tick': this.sfx.tick(beat % 2 === 0); break;
      case 'selfie':
        if (beat === 1) {
          this.sfx.shutter();
          const p = c.root.position.clone(); p.x += s * 0.45; p.y += s * 0.7; p.z += 0.3;
          this.particles.emit({ pos: p, count: 14, colors: ['#ffffff', '#fffbe0'], speed: [0.6, 2], size: [0.04, 0.09], life: [0.15, 0.35], shape: 2, gravity: 0, drag: 4 });
        }
        break;
      case 'buzz': this.sfx.buzz(); break;
      case 'read': if (beat > 0) this.sfx.pageTurn(); break;
      case 'type': this.sfx.keys(); break;
      case 'quack': if (beat > 0) this.sfx.quack(1 / Math.sqrt(Math.max(0.5, s))); break;
      case 'workout': if (beat > 0) this.sfx.hup(); break;
      case 'roll': case 'spin': if (beat === 0) this.sfx.chirp(s, 'giggle'); break;
      case 'sunbathe': if (beat === 0) this.particles.emit({ pos: top, count: 6, colors: ['#ffd27a', '#ffe9a8'], speed: [0.2, 0.6], up: 1, size: [0.05, 0.1], life: [0.8, 1.3], shape: 2, gravity: 0.5, drag: 2 }); break;
      default: break;
    }
  }

  spawnSticker(r: BuildResult & { ok: true }): Creature {
    const c = new Creature(r.spec, this.hooks);
    this.stage.scene.add(c.root, c.world);
    this.creatures.push(c);
    // the real object "leaves" its spot: inpainted background goes where it stood…
    if (r.extra.hole) { this.holes.set(c, r.extra.hole); this.redrawHoles(); }
    // …and the floor is wherever it was standing
    if (r.extra.floorY !== undefined) this.setFloor(r.extra.floorY);
    c.floorY = this.stage.floorY;
    this.sfx.snip();
    this.flash = 0.55;
    const b = r.spec.body.bounds;
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      const p = new THREE.Vector3(r.spec.at.x + Math.cos(a) * (b.maxX - b.minX) * 0.5, r.spec.at.y + Math.sin(a) * (b.maxY - b.minY) * 0.5, 0.1);
      this.particles.emit({ pos: p, count: 1, colors: ['#ffffff', '#e8b94a'], speed: [0.2, 0.8], size: [0.05, 0.1], life: [0.5, 0.9], shape: 2, gravity: 0, drag: 2 });
    }
    // too many friends: the oldest one says goodbye
    const alive = this.creatures.filter((x) => x.alive);
    if (alive.length > MAX_CREATURES) this.pop(alive[0]);
    return c;
  }

  awaken(c: Creature) {
    c.awaken(this.physics);
    this.sfx.pop(); this.sfx.wake();
    this.particles.emit({ pos: c.root.position.clone(), count: 120, colors: CONFETTI, speed: [2, 7], up: 2, size: [0.05, 0.11], life: [1.2, 2.2], shape: 1, gravity: -6, drag: 1.5 });
    this.tags.set(c, 3.5);
    this.society?.event(`${c.name} came to life`, `${c.identity.nounFa} زنده شد`);
  }

  pop(c: Creature) {
    const pos = c.root.position.clone();
    const col = '#' + c.color.getHexString();
    this.particles.emit({ pos, count: 90, colors: [col, col, '#ffffff', '#ff4d8b'], speed: [3, 9], size: [0.06, 0.16], life: [0.8, 1.5], shape: 1, gravity: -9 });
    this.sfx.pop();
    this.remove(c);
  }

  /** @param broken the object was smashed: it stays gone from the video too */
  remove(c: Creature, broken = false) {
    for (const [slot, held] of [...this.interaction.holding]) if (held === c) this.interaction.holding.delete(slot);
    if (this.puff.pending === c) { this.puff.pending = null; this.puff.phase = 'idle'; this.sfx.stopInflating(); }
    c.destroy(this.physics);
    this.creatures = this.creatures.filter((x) => x !== c);
    this.tags.delete(c);
    if (broken) { const h = this.holes.get(c); this.holes.delete(c); if (h) this.brokenHoles.push(h); return; }
    // the real object reappears where it was
    if (this.holes.delete(c)) this.redrawHoles();
  }
  private brokenHoles: HoleMap[] = [];
  private holes = new Map<Creature, HoleMap>();
  private redrawHoles() { this.stage.setHoles([...this.brokenHoles, ...this.holes.values()]); }

  /**
   * Keep hiding a real object only while it is really still there. Every 0.4 s each footprint is
   * compared with how the object looked when it was cut out; if it stays different (the object was
   * picked up / moved, the camera moved), the footprint is dropped and the live video shows again.
   */
  private holeCheckT = 0;
  private holeMiss = new Map<HoleMap, number>();
  private probe = document.createElement('canvas');
  private checkHoles(dt: number) {
    this.holeCheckT -= dt;
    if (this.holeCheckT > 0) return;
    this.holeCheckT = 0.4;
    const all = [...this.holes.entries(), ...this.brokenHoles.map((h) => [null, h] as const)];
    if (!all.length) return;
    this.probe.width = this.probe.height = 16;
    const g = this.probe.getContext('2d', { willReadFrequently: true })!;
    let changed = false;
    for (const [owner, h] of all) {
      const ref = h.ref;
      if (!ref) continue;
      // a hand over it right now is not "the object left"
      const W = this.source.width, H = this.source.height;
      const handOver = this.hands.hands.some((hd) => hd.lm.some((q) => {
        const r = this.vp.toRaw(q.x, q.y);
        return r.x * W > ref.x0 && r.x * W < ref.x0 + ref.w && r.y * H > ref.y0 && r.y * H < ref.y0 + ref.h;
      }));
      if (handOver) continue;
      g.drawImage(this.source.el, ref.x0, ref.y0, ref.w, ref.h, 0, 0, 16, 16);
      const d = g.getImageData(0, 0, 16, 16).data;
      // share of cells that clearly changed (robust to a global lighting drift, sensitive to the
      // object itself being gone even when it fills only part of its box)
      let changedCells = 0;
      for (let i = 0; i < 256; i++) {
        const dd = Math.abs(d[i * 4] - ref.rgb[i * 3]) + Math.abs(d[i * 4 + 1] - ref.rgb[i * 3 + 1]) + Math.abs(d[i * 4 + 2] - ref.rgb[i * 3 + 2]);
        if (dd > 75) changedCells++;
      }
      const miss = changedCells / 256 > 0.3 ? (this.holeMiss.get(h) ?? 0) + 1 : 0;
      this.holeMiss.set(h, miss);
      if (miss >= 3) {
        changed = true;
        if (owner) this.holes.delete(owner);
        this.brokenHoles = this.brokenHoles.filter((x) => x !== h);
        this.holeMiss.delete(h);
      }
    }
    if (changed) this.redrawHoles();
  }
  setFloor(y: number) {
    const f = Math.max(-1.2, Math.min(3.2, y));
    this.stage.setFloor(f);
    this.particles.floorY = f;
    this.physics.buildBounds(this.stage);
  }

  /** Your real hands are drawn in front of the creatures (person mask ∩ hand capsules). */
  private occT = 0;
  private personMask: { w: number; h: number; data: Float32Array } | null = null;
  private maskCanvas = document.createElement('canvas');
  private updateOcclusion(dt: number) {
    const oc = this.stage.occCanvas;
    const g = oc.getContext('2d')!;
    g.clearRect(0, 0, oc.width, oc.height);
    const hands = this.hands.hands.filter((h) => h.lost === 0);
    if (this.source.kind !== 'camera' || !hands.length) { this.stage.occTex.needsUpdate = true; return; }
    const sx = oc.width / this.stage.width, sy = oc.height / this.stage.height;
    // person mask from the worker, ~15 Hz (non-blocking)
    this.occT -= dt;
    if (this.occT <= 0) { this.occT = 1 / 15; this.vision.pumpPerson(this.source.el); }
    this.personMask = this.vision.personMask;
    g.save();
    g.scale(sx, sy);
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.strokeStyle = '#fff'; g.fillStyle = '#fff';
    for (const h of hands) {
      g.lineWidth = h.size * (this.personMask ? 0.42 : 0.24);
      g.beginPath();
      for (const [a, b] of BONES) { g.moveTo(h.lm[a].x, h.lm[a].y); g.lineTo(h.lm[b].x, h.lm[b].y); }
      g.stroke();
      const hull = convexHull(h.lm);
      g.beginPath(); hull.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath();
      if (!this.personMask) g.fill();
    }
    g.restore();
    if (this.personMask) {
      // keep only real (segmented) skin pixels inside the capsules
      const m = this.personMask;
      if (this.maskCanvas.width !== m.w || this.maskCanvas.height !== m.h) { this.maskCanvas.width = m.w; this.maskCanvas.height = m.h; }
      const mg = this.maskCanvas.getContext('2d')!;
      const img = mg.createImageData(m.w, m.h);
      for (let i = 0; i < m.w * m.h; i++) { img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255; img.data[i * 4 + 3] = Math.min(255, m.data[i] * 320); }
      mg.putImageData(img, 0, 0);
      g.save();
      g.globalCompositeOperation = 'destination-in';
      // raw → display (mirrored, cover) → occlusion canvas
      const vp = this.vp;
      g.setTransform(-vp.vw * vp.scale * sx / m.w, 0, 0, vp.vh * vp.scale * sy / m.h, (vp.ox + vp.vw * vp.scale) * sx, vp.oy * sy);
      g.drawImage(this.maskCanvas, 0, 0);
      g.restore();
    }
    this.stage.occTex.needsUpdate = true;
  }

  // ---------------- frame ----------------

  /** Advance the simulation synchronously (tests; works even when the tab is throttled). */
  advance(seconds: number, fps = 30) {
    const dt = 1 / fps;
    for (let t = 0; t < seconds; t += dt) {
      this.time += dt;
      try { this.tick(dt, this.time); } catch (e) { this.lastError = String((e as Error)?.stack ?? e); }
    }
  }

  private frame(ms: number) {
    const now = ms / 1000;
    const rawDt = Math.max(1e-3, now - this.last);
    const dt = Math.min(0.1, rawDt);
    this.last = now;
    this.time += dt;
    this.fps = this.fps * 0.95 + (1 / rawDt) * 0.05;
    this.adaptQuality(rawDt);
    const t = this.time;
    try { this.tick(dt, t); } catch (e) { this.lastError = String((e as Error)?.stack ?? e); console.error(e); }
    requestAnimationFrame((x) => this.frame(x));
  }

  private bgFrame = -1;
  private handsSeq = 0;
  private handsT = 0;
  private slowT = 0;
  private quality = 2;
  /** Weak GPU (or none): drop pixel ratio, then shadow resolution, so interaction stays responsive. */
  private adaptQuality(dt: number) {
    // very long frames mean the tab is throttled (hidden), not a slow GPU
    if (this.time < 3 || this.quality === 0 || dt > 0.25) return;
    this.slowT = dt > 1 / 28 ? this.slowT + dt : Math.max(0, this.slowT - dt * 0.5);
    if (this.slowT < 2.5) return;
    this.slowT = 0;
    this.quality--;
    if (this.quality === 1) this.stage.renderer.setPixelRatio(1);
    else { this.stage.renderer.setPixelRatio(0.75); this.stage.sun.shadow.mapSize.set(1024, 1024); this.stage.sun.shadow.map?.dispose(); this.stage.sun.shadow.map = null; }
    this.resize();
  }

  private tick(dt: number, t: number) {
    const src = this.source;
    src.update(t);
    if (src.width !== this.vp.vw || src.height !== this.vp.vh) this.resize();
    if (src.frame !== this.bgFrame) { this.bgFrame = src.frame; this.stage.markBgDirty(); }
    this.stage.updateLighting(src.el, dt);

    // hands
    if (this.sim) this.hands.update(this.sim.landmarks(), t, dt);
    else {
      // hand tracking runs in the worker; results arrive a frame later and never block rendering
      if (src.frame !== this.lastFrame) { this.lastFrame = src.frame; this.vision.pumpHands(src.el); }
      if (this.vision.handsSeq !== this.handsSeq) {
        this.handsSeq = this.vision.handsSeq;
        const hdt = Math.max(1 / 120, t - this.handsT); this.handsT = t;
        this.hands.updateFromMediaPipe(this.vision.hands.map((h) => h.map(([x, y, z]) => ({ x, y, z }))), this.vp, t, hdt);
      }
    }
    this.updatePointerHand(t);
    const allHands = this.pointerHand ? [...this.hands.hands, this.pointerHand] : this.hands.hands;

    // breath
    this.mic.manual = Math.max(this.keyBlow || this.btnBlow ? 1 : 0, this.simBlow);
    this.blow = this.mic.update(dt);
    this.hud.setMic(this.mic.enabled, this.mic.micStrength);
    this.stepSoundT -= dt;

    if (this.mode === 'body') this.tickBody(dt, t);
    else this.tickPuff(dt, t, allHands);

    for (const h of this.hands.hands) { h.justPinched = false; h.justReleased = false; }
    this.hud.update(dt);
    // voice readiness, always visible next to the Talk button
    this.voiceStatusT -= dt;
    if (this.voiceStatusT <= 0) {
      this.voiceStatusT = 1;
      const stt = this.listener.status === 'ready' ? tr('sttReady') : this.listener.status === 'missing' ? tr('sttMissing') : tr('sttLoading');
      const llm = this.llm.available ? `${tr('brain')}: ${this.llm.model?.replace(/^.*\//, '').replace(/-GGUF/i, '')}` : tr('brainOff');
      this.hud.setVoiceStatus(`${stt} · ${llm}`, this.listener.status === 'ready' && this.llm.available);
      if (!this.llm.available && Math.random() < 0.2) void this.llm.detect(new URLSearchParams(location.search).get('llm'));
    }
    this.hud.setRecording(this.recorder.recording, (performance.now() - this.recorder.startedAt) / 1000);
    this.recorder.capture([this.dom.gl, this.dom.ov], this.stage.width, this.stage.height);
  }

  private tickPuff(rdt: number, t: number, allHands: Hand[]) {
    // light blades (real time), then everything physical runs on scaled time (bullet time)
    this.blades.update(this.hands.hands, rdt, t, this.stage.height);
    this.updateTimeScale(rdt);
    const dt = rdt * this.timeScale;
    const hands = allHands.filter((h) => !this.blades.isArmed(h.slot));
    this.puff.update(rdt, hands, this.blow);
    this.interaction.update(hands, this.creatures, rdt, t);
    this.bladeHits(rdt);
    // breath as wind when nothing is being inflated
    if (!this.puff.pending && this.blow > 0.25) {
      for (const c of this.creatures) c.wind(this.blow, dt);
      if (Math.random() < this.blow * 0.8) {
        const p = new THREE.Vector3(rand(-this.stage.halfW, this.stage.halfW), rand(0.3, 4), 2.2);
        this.particles.emit({ pos: p, count: 1, colors: ['#ffffff'], dir: new THREE.Vector3(0, 0.1, -1), spread: 0.1, speed: [6, 10], size: [0.03, 0.05], life: [0.4, 0.7], gravity: 0, drag: 0 });
      }
    }
    // eyes follow the nearest fingertip, else the camera
    const tips = hands.map((h) => this.stage.screenToWorld(h.tip.x, h.tip.y, 1.5));
    for (const c of this.creatures) {
      let best: THREE.Vector3 | null = null, bd = Infinity;
      for (const p of tips) { const d = p.distanceTo(c.root.position); if (d < bd) { bd = d; best = p; } }
      c.look.copy(best ?? new THREE.Vector3(Math.sin(t * 0.3 + c.id) * 2, 2.2, 12));
    }
    const circles = this.creatures.filter((c) => c.alive).map((c) => c.screenCircle(this.stage));
    this.physics.updateHands(this.hands.hands, this.stage, this.interaction.grabbingSlots(), (h) =>
      circles.some((sc) => Math.hypot(sc.x - h.pinch.x, sc.y - h.pinch.y) < sc.r * 1.3 || Math.hypot(sc.x - h.palm.x, sc.y - h.palm.y) < sc.r * 1.2));
    // what each creature perceives of the nearest hand (flinch, cower, wake up)
    for (const c of this.creatures) {
      if (c.state !== 'alive') continue;
      const sc = c.screenCircle(this.stage);
      let near = Infinity, sp = 0, pose = 'none', hx: number | null = null;
      for (const h of this.hands.hands) {
        const d = Math.hypot(h.palm.x - sc.x, h.palm.y - sc.y) / Math.max(10, sc.r);
        if (d < near) { near = d; sp = Math.hypot(h.vel.x, h.vel.y); pose = h.stablePose; hx = this.stage.screenToWorld(h.palm.x, h.palm.y, 0).x; }
      }
      c.sense(near, sp, pose, hx);
    }
    // walking is applied every physics substep, so contact friction never fights it
    this.physics.step(dt, () => { for (const c of this.creatures) c.preStep(); });
    this.gameTime += dt;
    for (const c of this.creatures) c.update(dt, this.gameTime, this.physics, this.stage);
    for (const c of [...this.creatures]) if (c.life <= 0) this.pop(c);
    if (this.society.lang !== getLang()) { this.society.lang = this.llm.lang = getLang(); void this.llm.detect(new URLSearchParams(location.search).get('llm')); }
    this.society.update(dt, this.creatures, this.hands.hands.length > 0 || this.pointer.down || this.listener.recording);
    this.shatter.update(dt);
    this.particles.update(dt);
    this.updateOcclusion(rdt);
    this.checkHoles(rdt);
    this.updateBladeLights();
    this.impactFlash = Math.max(0, this.impactFlash - rdt * 4);
    this.stage.setFx(Math.min(1, (1 - this.timeScale) * 1.15), this.impactFlash);
    this.stage.render(t, true);

    // overlay
    const o = this.overlay;
    o.clear();
    o.hands(this.hands.hands, this.interaction.grabbingSlots(), !!this.sim);
    this.blades.draw(o.g, t);
    for (const w of this.comics) { w.age += rdt; o.comic(w.p, w.text, w.age, w.rot, w.color); }
    for (const b of this.society.bubbles) {
      const top = b.c.root.position.clone(); top.y += b.c.bodySize * 0.6 + 0.15;
      o.bubble(this.stage.worldToScreen(top), b.text, Math.min(1, (b.dur - b.t) * 3, b.t * 6));
    }
    for (const c of this.society.thinking) {
      if (!c.alive || this.society.bubbles.some((b) => b.c === c)) continue;
      const top = c.root.position.clone(); top.y += c.bodySize * 0.6 + 0.1;
      const sp = this.stage.worldToScreen(top);
      o.thought({ x: sp.x + 24, y: sp.y - 10 }, 'think', t);
    }
    if (this.society.active) for (const c of this.creatures) {
      if (this.society.thinking.has(c)) continue;
      const act = this.society.thought(c);
      if (!act || this.society.bubbles.some((b) => b.c === c)) continue;
      const top = c.root.position.clone(); top.y += c.bodySize * 0.6 + 0.1;
      const sp = this.stage.worldToScreen(top);
      o.thought({ x: sp.x + 24, y: sp.y - 10 }, act, t + c.id);
    }
    for (const c of this.creatures) {
      if (c.emote.kind !== 'sleep') continue;
      const top = c.root.position.clone(); top.y += c.bodySize * 0.55;
      o.zzz(this.stage.worldToScreen(top), t + c.id);
    }
    this.comics = this.comics.filter((w) => w.age < 1.5);
    if (this.puff.phase === 'aim' && this.puff.aim) o.aimRing(this.puff.aim, this.puff.dwellProgress, t);
    if (this.puff.phase === 'cutting' && this.puff.aim) o.aimRing(this.puff.aim, 1, t);
    if (this.puff.phase === 'drawing') o.stroke(this.puff.stroke, t);
    const pend = this.puff.pending;
    if (pend) {
      const sc = pend.screenCircle(this.stage);
      o.blowMeter(sc, sc.r * 1.05 + 14, pend.inflate, this.blow, t);
    }
    for (const [c, left] of this.tags) {
      const nl = left - dt;
      if (nl <= 0) { this.tags.delete(c); continue; }
      this.tags.set(c, nl);
      const top = c.root.position.clone(); top.y += c.bodySize * 0.55 + 0.3;
      o.tag(this.stage.worldToScreen(top), `${tr('born')} ${c.name}!`, Math.min(1, nl * 2));
    }
    this.flash = Math.max(0, this.flash - rdt * 2.5);
    o.flash(this.flash);
    this.updateHint(rdt);
  }

  // ---------------- talking with the creatures ----------------

  private talking = false;
  private voiceStatusT = 0;
  /** Last speech-to-text time, ms (harness). */
  lastSttMs = 0;
  /** Push-to-talk: record while held; on release transcribe locally and let the creature answer. */
  async talk(down: boolean) {
    if (down) {
      if (this.talking) return;
      const alive = this.creatures.filter((c) => c.alive && c.rb);
      if (!alive.length) { this.hud.toast(tr('noCreature')); return; }
      if (this.listener.status === 'missing') { this.hud.toast(tr('voiceMissing'), 3.5); return; }
      if (!this.llm.available) { await this.llm.detect(new URLSearchParams(location.search).get('llm')); if (!this.llm.available) { this.hud.toast(tr('llmOffline'), 3.5); return; } }
      if (!this.mic.enabled) await this.toggleMic();
      if (!this.mic.source) return;
      this.sfx.resume();
      this.talking = true;
      this.society.listen();
      this.listener.start(this.sfx.ctx, this.mic.source);
      this.hud.setTalking(true);
      this.hud.toast(tr('listening'), 9);
      return;
    }
    if (!this.talking) return;
    this.talking = false;
    this.hud.setTalking(false);
    this.hud.toast(tr('thinking'), 1.6);
    const t0 = performance.now();
    const text = await this.listener.stop(getLang() === 'fa' ? 'persian' : 'english');
    this.lastSttMs = performance.now() - t0;
    if (!text) {
      const e = this.listener.error;
      this.hud.toast(e === 'no sound from the microphone' ? tr('micSilent') : e === 'too short' ? tr('tooShort') : e ? `${tr('voiceError')}: ${e.slice(0, 70)}` : tr('heardNothing'), 3.5);
      return;
    }
    // what you said is never written on screen: the creature just answers
    this.hud.hideToast();
    // who are you talking to? the creature nearest your hand, else the one in the middle
    const alive = this.creatures.filter((c) => c.alive && c.rb && !c.piece);
    if (!alive.length) return;
    const h = this.hands.hands[0];
    const ref = h ? h.tip : { x: this.stage.width / 2, y: this.stage.height / 2 };
    const target = alive.reduce((a, b) => {
      const sa = a.screenCircle(this.stage), sb = b.screenCircle(this.stage);
      return Math.hypot(sa.x - ref.x, sa.y - ref.y) <= Math.hypot(sb.x - ref.x, sb.y - ref.y) ? a : b;
    });
    target.sayHi();
    this.llm.lastError = '';
    const answered = await this.society.userSaid(text, target, getLang());
    if (!answered) this.hud.toast(`Ollama: ${this.llm.lastError || 'no answer'}`, 4);
  }

  // ---------------- light blade, shattering, bullet time ----------------

  blades = new BladeSystem();
  shatter!: Shatter;
  timeScale = 1;
  private gameTime = 0;
  private bulletT = 0;
  private hitStopT = 0;
  private impactFlash = 0;
  private sliceCooldown = 0;
  private sizzleT = 0;
  private swooshT = 0;
  private bladeLights: THREE.PointLight[] = [];
  private comics: { p: V2; text: string; age: number; rot: number; color: string }[] = [];

  private setupBlades() {
    this.shatter = new Shatter(this.stage.scene, this.physics);
    let clinkT = 0;
    this.shatter.onClink = (v) => {
      const now = performance.now();
      if (now - clinkT > 40) { clinkT = now; this.sfx.clink(v, this.timeScale < 0.5 ? 0.55 : 1); }
    };
    this.blades.onIgnite = () => { this.sfx.ignite(); this.hud.toast(tr('blade'), 2.6); };
    this.blades.onRetract = () => this.sfx.retract();
    for (let i = 0; i < 2; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 4.5, 1.6);
      this.stage.scene.add(l);
      this.bladeLights.push(l);
    }
  }

  private updateTimeScale(rdt: number) {
    let target = 1;
    if (this.hitStopT > 0) { this.hitStopT -= rdt; target = 0.02; }
    else if (this.bulletT > 0) {
      this.bulletT -= rdt;
      target = this.bulletT > 0.55 ? 0.14 : 0.14 + (1 - this.bulletT / 0.55) * 0.86;
      if (this.bulletT <= 0) this.sfx.slowmoOut();
    }
    this.timeScale += (target - this.timeScale) * Math.min(1, rdt * (target < this.timeScale ? 30 : 8));
  }

  private startSlowmo() {
    if (this.bulletT <= 0) this.sfx.slowmoIn();
    this.hitStopT = 0.08;
    this.bulletT = 1.9;
    this.impactFlash = 0.55;
  }

  private updateBladeLights() {
    const blades = [...this.blades.blades.values()];
    this.bladeLights.forEach((l, i) => {
      const b = blades[i];
      if (!b || b.ext <= 0) { l.intensity = 0; return; }
      const mid = { x: (b.base.x + b.tip.x) / 2, y: (b.base.y + b.tip.y) / 2 };
      l.position.copy(this.stage.screenToWorld(mid.x, mid.y, 0.8));
      l.color.set(b.color);
      l.intensity = 9 * b.ext;
    });
    for (const b of blades) this.sfx.hum(b.slot, b.ext, b.speed, this.timeScale < 0.5 ? 0.6 : 1);
    for (let s = 0; s < 2; s++) if (!this.blades.blades.has(s)) this.sfx.hum(s, 0, 0);
  }

  /**
   * What the blades touch. Only a deliberate cut counts: the blade must have been out a moment,
   * the swing must be fast, and it must pass through the creature's middle. A slow touch sizzles
   * and nudges. A fast punch with a fist (no blade) smashes into shards instead.
   */
  private bladeHits(rdt: number) {
    this.sliceCooldown -= rdt; this.sizzleT -= rdt; this.swooshT -= rdt;
    const fast = 1100 * (this.stage.height / 768);
    for (const s of this.blades.swings()) {
      if (s.speed > fast * 1.2 && this.swooshT <= 0) { this.sfx.swoosh(s.speed); this.swooshT = 0.25; }
      for (const c of [...this.creatures]) {
        if (!c.alive || c.state === 'standing' || c.piece) continue;
        const sc = c.screenCircle(this.stage);
        const deliberate = s.speed > fast && s.armedFor > 0.35 && this.sliceCooldown <= 0;
        if (deliberate && sweptHitsCircle(s, sc, sc.r * 0.55)) { this.slice(c, s, sc); break; }
        if (!sweptHitsCircle(s, sc, sc.r * 0.8)) continue;
        if (this.sizzleT <= 0) {
          this.sizzleT = 0.15; this.sfx.sizzle();
          c.rb?.applyImpulse({ x: s.motion.x * 1.5 * c.mass(), y: 1.2 * c.mass(), z: 0 }, true);
          c.jiggle(0.3);
          const p = this.stage.screenToWorld(sc.x, sc.y, c.root.position.z);
          this.particles.emit({ pos: p, count: 8, colors: [s.color, '#ffffff', '#ffd27a'], speed: [2, 5], size: [0.02, 0.05], life: [0.2, 0.5], gravity: -8 });
        }
      }
    }
    // a hit with the hand (fist, open hand, back of the hand…) launches it the way the hand moved
    for (const h of this.hands.hands) {
      // letting go of a pinch makes the fingertips jump: that is a release, not a hit
      if (h.pinching || this.interaction.holding.has(h.slot)) this.lastPinchT.set(h.slot, this.time);
      if (h.pinching || this.blades.isArmed(h.slot) || this.interaction.holding.has(h.slot)) continue;
      if (this.time - (this.lastPinchT.get(h.slot) ?? -9) < 0.45) continue;
      const sp = Math.hypot(h.palmVel.x, h.palmVel.y);
      if (sp < 650 * (this.stage.height / 768)) continue;
      const contacts = [h.palm, h.tip, { x: h.lm[12].x, y: h.lm[12].y }, { x: h.lm[4].x, y: h.lm[4].y }];
      for (const c of this.creatures) {
        if (!c.alive || !c.rb || c.state === 'grabbed' || c.state === 'standing' || (this.knockCd.get(c) ?? 0) > this.time) continue;
        const sc = c.screenCircle(this.stage);
        if (!contacts.some((p) => Math.hypot(p.x - sc.x, p.y - sc.y) < sc.r * 0.95)) continue;
        this.knockCd.set(c, this.time + 0.5);
        const upp = this.stage.unitsPerPx(c.root.position.z);
        // same speed as the hand, in the hand's direction, with a little lift so it flies
        const v = new THREE.Vector3(h.palmVel.x * upp, -h.palmVel.y * upp, 0);
        if (v.length() > 28) v.setLength(28);
        v.y += Math.min(4, v.length() * 0.25);
        v.z = rand(-0.6, 0.6);
        c.knock(v);
        const at = this.stage.screenToWorld(sc.x, sc.y, c.root.position.z);
        this.particles.emit({ pos: at, count: 18, colors: ['#ffffff', '#ffd27a'], speed: [2, 6], size: [0.03, 0.07], life: [0.3, 0.6], shape: 2, gravity: -4 });
        this.sfx.thud(v.length()); this.sfx.whoosh(v.length());
        if (v.length() > 14) this.comics.push({ p: { x: sc.x, y: sc.y }, text: pick(['BONK!', 'WHAM!', 'BOP!']), age: 0, rot: rand(-0.3, 0.3), color: pick(['#ff6b5a', '#e8b94a', '#38c8ff']) });
        this.society?.event(`the human hit ${c.name} and sent it flying`, `آدم زد و ${c.name} را پرت کرد`);
      }
    }
  }
  private knockCd = new Map<Creature, number>();
  private lastPinchT = new Map<number, number>();
  private cake = (() => {
    // the inside of everything is sponge cake (a little joke that makes cuts satisfying)
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const g = cv.getContext('2d')!;
    g.fillStyle = '#f3dcae'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 900; i++) {
      g.fillStyle = `rgba(${150 + Math.random() * 40},${105 + Math.random() * 30},${50 + Math.random() * 30},${0.15 + Math.random() * 0.35})`;
      g.beginPath(); g.arc(Math.random() * 256, Math.random() * 256, 0.8 + Math.random() * 3.2, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = 'rgba(255,250,240,0.35)';
    for (let i = 0; i < 300; i++) { g.beginPath(); g.arc(Math.random() * 256, Math.random() * 256, 0.6 + Math.random() * 1.5, 0, Math.PI * 2); g.fill(); }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92 });
  })();

  /** A clean cut: two closed halves fly apart; each half lives on for a few funny seconds. */
  private slice(c: Creature, sw: Swing, sc: { x: number; y: number; r: number }) {
    // A fast blade can be well past the creature by the end of the frame: cut where it actually
    // swept across the creature's centre (interpolate between the previous and current blade).
    const side = (b: V2, t: V2) => { const dx = t.x - b.x, dy = t.y - b.y; return ((sc.x - b.x) * dy - (sc.y - b.y) * dx) / (Math.hypot(dx, dy) || 1); };
    const d0 = side(sw.prevBase, sw.prevTip), d1 = side(sw.base, sw.tip);
    const f = d0 !== d1 && Math.sign(d0) !== Math.sign(d1) ? d0 / (d0 - d1) : 1;
    const lerp2 = (a: V2, b: V2) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
    const s = { ...sw, base: lerp2(sw.prevBase, sw.base), tip: lerp2(sw.prevTip, sw.tip) };
    const vx = s.tip.x - s.base.x, vy = s.tip.y - s.base.y;
    const tt = Math.max(0, Math.min(1, ((sc.x - s.base.x) * vx + (sc.y - s.base.y) * vy) / (vx * vx + vy * vy || 1)));
    const hp = { x: s.base.x + vx * tt, y: s.base.y + vy * tt };
    const hit = this.stage.screenToWorld(hp.x, hp.y, c.root.position.z);
    // the cut plane contains the blade and the view direction
    const bladeW = new THREE.Vector3(vx, -vy, 0).normalize();
    const nW = new THREE.Vector3(-bladeW.y, bladeW.x, 0).normalize();
    c.root.updateMatrixWorld(true);
    const M = c.body.matrixWorld;
    const pL = hit.clone().applyMatrix4(M.clone().invert());
    const nL = nW.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(M).transpose()).normalize();
    const halves = sliceBody(c.shape, nL, nL.dot(pL));
    if (!halves) { this.smash(c, hp, s.motion); return; }
    const swing = new THREE.Vector3(s.motion.x, -s.motion.y, 0).normalize();
    halves.forEach((h, i) => {
      const spec = { ...c.spec, body: h.body, capMaterial: this.cake, growTo: undefined };
      const piece = new Creature(spec, this.hooks);
      piece.setScale(c.userScale);
      piece.root.position.copy(h.centre.clone().applyMatrix4(M));
      piece.root.quaternion.copy(c.root.quaternion);
      this.stage.scene.add(piece.root, piece.world);
      this.creatures.push(piece);
      const away = nW.clone().multiplyScalar(i === 0 ? 1 : -1);
      const vel = swing.clone().multiplyScalar(2.5).addScaledVector(away, 3.2).add(new THREE.Vector3(0, 3 + Math.random() * 2, 0.5));
      const spin = new THREE.Vector3(rand(-2, 2), rand(-2, 2), (i === 0 ? 1 : -1) * rand(3, 6));
      piece.spawnPiece(this.physics, vel, spin, h.hasLegs ? 'runner' : 'flopper');
    });
    this.sfx.chirp(c.bodySize, 'scared', 0.45);
    this.sfx.sizzle(); this.sfx.whoosh(14);
    this.particles.emit({ pos: hit, count: 50, colors: [s.color, '#ffffff', '#ffd27a'], dir: swing, spread: 0.7, speed: [3, 10], size: [0.02, 0.05], life: [0.3, 0.8], gravity: -6, drag: 1.5 });
    this.particles.emit({ pos: hit, count: 40, colors: ['#f3dcae', '#e8c48a', '#fffaf0'], speed: [1, 4], size: [0.03, 0.07], life: [0.8, 1.6], shape: 1, gravity: -9 });
    this.comics.push({ p: hp, text: pick(['SLICE!', 'SHNK!', 'ZWING!']), age: 0, rot: rand(-0.25, 0.25), color: pick(['#ff4d8b', '#38c8ff', '#e8b94a']) });
    this.society?.event(`${c.name} was sliced in half by the human's light blade`, `آدم ${c.name} را با شمشیر نوری نصف کرد`);
    this.remove(c, true);
    this.startSlowmo();
    this.sliceCooldown = 0.8;
  }

  /** A hard punch: shards, popped-off eyes and sneakers, bullet time. */
  private smash(c: Creature, at: V2, dir: V2) {
    const hit = this.stage.screenToWorld(at.x, at.y, c.root.position.z);
    const swing = new THREE.Vector3(dir.x, -dir.y, 0).normalize();
    this.sfx.chirp(c.bodySize, 'scared', 0.45);
    this.shatter.explode(c, hit, swing, true);
    const col = '#' + c.color.getHexString();
    this.particles.emit({ pos: hit, count: 45, colors: [col, col, '#ece4d6'], speed: [1, 5], size: [0.03, 0.08], life: [0.8, 1.6], shape: 1, gravity: -9 });
    this.sfx.shatter(0.5);
    this.comics.push({ p: at, text: pick(['KRSH!', 'POW!', 'CRACK!']), age: 0, rot: rand(-0.25, 0.25), color: pick(['#ff4d8b', '#e8b94a', '#ff6b5a']) });
    this.remove(c, true);
    this.startSlowmo();
    this.sliceCooldown = 1;
  }
  readonly crowd = new Crowd(this.vision);

  private tickBody(dt: number, t: number) {
    this.personT -= dt;
    if (this.personT <= 0) {
      this.personT = 1 / 20;
      if (this.body.simBody) this.body.setPersonMask(null, this.vp);
      else if (this.source.kind === 'camera') {
        this.vision.pumpPerson(this.source.el);
        this.body.setPersonMask(this.vision.personMask, this.vp);
      }
    }
    this.body.look = { src: this.source.kind === 'camera' ? this.source.el : null, face: null, vw: this.source.width, vh: this.source.height };
    this.body.hold = !this.crowd.ready;
    this.body.update(dt, this.blow > 0.2 ? this.blow : 0);
    this.crowd.update(this.body.world.critters, this.body.cell, this.stage, this.body.look, this.body.world.speed, dt);
    this.body.draw(this.stage.beginLevel(), t);
    this.stage.renderLevel(t, this.crowd.scene);
    this.overlay.clear();
    this.body.drawTop(this.overlay.g);
    this.hud.showBlow(false);
    this.hud.setHint(this.crowd.ready ? 'body' : 'bodyLook', this.crowd.ready ? tr('bodyHint') : tr('bodyLook'), this.sim ? tr('demoKeys') : '', 'mint');
  }

  private updateHint(dt: number) {
    const sub = this.sim ? tr('demoKeys') : '';
    const p = this.puff;
    this.hud.showBlow(!!p.pending);
    if (p.pending) return this.hud.setHint('sticker', tr('sticker'), '', 'mint');
    if (this.blades.blades.size) return this.hud.setHint('blade', tr('blade'), '', 'lavender');
    if (p.phase === 'cutting') return this.hud.setHint('cutting', tr('cutting'), '', 'ochre');
    if (p.phase === 'aim') return this.hud.setHint('aim', tr('objAim'), '', 'pink');
    if (p.phase === 'drawing') return this.hud.setHint('drawing', tr('drawing'), '', 'pink');
    const hasPets = this.creatures.some((c) => c.alive);
    this.hintFlip += dt;
    const showPlay = hasPets && Math.floor(this.hintFlip / 6) % 2 === 0;
    if (showPlay) return this.hud.setHint('play', tr('play'), sub, 'lavender');
    this.hud.setHint(p.sub, p.sub === 'object' ? tr('objIdle') : tr('drawIdle'), sub, 'peach');
  }
}
