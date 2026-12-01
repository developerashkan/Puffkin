import * as THREE from 'three';
import { RAPIER, type Physics } from '../world/physics';
import type { Stage } from '../world/stage';
import { clamp, damp, rand } from '../util/math';
import type { Anatomy } from './inflate';
import type { BodyData } from './body';
import { Limb } from './limbs';
import { makeName } from './names';
import { identityOf, type Hobby, type Identity } from './identity';

const usedNames = new Set<string>();
function nameFor(id: Identity) {
  const free = id.names.filter((n) => !usedNames.has(n));
  const n = free.length ? free[Math.floor(Math.random() * free.length)] : makeName();
  usedNames.add(n);
  return n;
}

export type CreatureState = 'sticker' | 'standing' | 'alive' | 'grabbed' | 'flying' | 'dizzy' | 'recover' | 'dead';

export interface CreatureSpec {
  /** Mesh + anatomy, built in the vision worker (objects) or on the main thread (drawings). */
  body: BodyData;
  texture: THREE.Texture;
  /** World position of the outline centre (on the z = 0 plane). */
  at: THREE.Vector3;
  color: THREE.Color;
  source: 'object' | 'drawing';
  /** Small square thumbnail (for the body-mode critters). */
  thumb: HTMLCanvasElement;
  /** Scale reached when fully inflated (objects start at their real size). */
  growTo?: number;
  /** Material for a cut face (halves of a sliced creature). */
  capMaterial?: THREE.Material;
  /** What the object is (from the on-device classifier), for its persona. */
  label?: string;
}

/** Events a creature reports to the app (sounds, particles, UI). */
export interface CreatureHooks {
  onLand(c: Creature, impact: number): void;
  onChirp(c: Creature, mood: 'happy' | 'scared' | 'giggle' | 'hello' | 'dizzy' | 'ouch' | 'angry' | 'thanks'): void;
  /** Mood moments for effects: steam when angry, hearts when happy. */
  onMood?(c: Creature, kind: 'angry' | 'happy'): void;
  onStep(c: Creature): void;
  /** A pastime beat (sounds/particles): 0 at the start, then every beat. */
  onHobby?(c: Creature, hobby: Hobby, beat: number): void;
}

// Real googly eyes: white plastic base, a loose black disc, a clear glossy dome on top.
const EYE_BASE_MAT = new THREE.MeshPhysicalMaterial({ color: 0xfbfbf8, roughness: 0.35, clearcoat: 0.4 });
const PUPIL_MAT = new THREE.MeshPhysicalMaterial({ color: 0x080808, roughness: 0.3, clearcoat: 0.6 });
const DOME_MAT = new THREE.MeshPhysicalMaterial({
  color: 0xffffff, roughness: 0.02, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02,
  transparent: true, opacity: 0.16, envMapIntensity: 2.2, depthWrite: false,
});
const MOUTH_MAT = new THREE.MeshStandardMaterial({ color: 0x2a0a12, roughness: 0.7, side: THREE.DoubleSide });
const TONGUE_MAT = new THREE.MeshStandardMaterial({ color: 0xe0566e, roughness: 0.6 });
const SMILE_MAT = new THREE.MeshStandardMaterial({ color: 0x1a0a0a, roughness: 0.6 });
const STAR_SHAPE = (() => {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 0.45 : 1, a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    if (i === 0) s.moveTo(Math.cos(a) * r, Math.sin(a) * r); else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  return s;
})();
const STAR_GEO = new THREE.ExtrudeGeometry(STAR_SHAPE, { depth: 0.25, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 2 });
const STAR_MAT = new THREE.MeshPhysicalMaterial({ color: 0xe8b94a, roughness: 0.3, metalness: 0.2, clearcoat: 1, emissive: 0x6a4a00, emissiveIntensity: 0.4 });

/** Soft contact shadow (ambient occlusion blob) shared by all creatures. */
const BLOB_TEX = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,0.75)'); grad.addColorStop(0.45, 'rgba(0,0,0,0.35)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
})();

let NEXT_ID = 1;

interface Eye { group: THREE.Group; pupil: THREE.Mesh; base: THREE.Vector3; grad: THREE.Vector2; p: THREE.Vector2; v: THREE.Vector2 }
interface Foot { planted: THREE.Vector3; from: THREE.Vector3; to: THREE.Vector3; t: number; stepping: boolean }

const STAND_TIME = 0.75;

export class Creature {
  readonly id = NEXT_ID++;
  readonly name: string;
  /** Who it is, from what the object is: shape, persona, voice and pastimes. */
  readonly identity: Identity;
  /** Current pastime (emote 'hobby'). */
  hobby: Hobby | null = null;
  private hobbyBeat = 0;
  /** Seconds walking without getting closer (blocked): pick somewhere else. */
  private stuckT = 0;
  private lastDist = Infinity;
  /** Metres walked (harness). */
  walked = 0;
  /** Seconds spent at the calling hand; after a greeting it goes back to its own business. */
  private calledT = 0;
  readonly root = new THREE.Group();
  readonly visual = new THREE.Group();
  readonly body: THREE.Mesh;
  readonly shape: BodyData;
  readonly anatomy: Anatomy;
  readonly color: THREE.Color;
  readonly spec: CreatureSpec;
  readonly uniforms = {
    uTime: { value: 0 }, uJig: { value: 0 }, uPoke: { value: new THREE.Vector4(0, 0, 0, 0) },
  };
  state: CreatureState = 'sticker';
  stateT = 0;
  inflate = 0.04;
  grow = 0;
  userScale = 1;
  deform = new THREE.Vector2(1, 1);
  rb?: RAPIER.RigidBody;
  col?: RAPIER.Collider;
  /** Floor height the creature stands on (set by the app). */
  floorY = 0;
  private colScale = 1;
  private colDirty = 0;
  private eyes: Eye[] = [];
  private mouthOpenMesh: THREE.Group;
  private smile: THREE.Mesh;
  private brows: THREE.Mesh[] = [];
  /** -1 furious … 0 fine … +1 delighted. Hits and crashes lower it; help and petting raise it. */
  mood = 0;
  /** Seconds since the human hit it (crashes during this time are the human's fault). */
  private hitT = 0;
  private helped = false;
  private steamT = 0;
  private legs: Limb[] = [];
  private arms: Limb[] = [];
  private feet: Foot[] = [];
  private stars = new THREE.Group();
  private blob: THREE.Mesh;
  private mat: THREE.MeshPhysicalMaterial;
  readonly limbs = new THREE.Group();
  /** World-space extras added to the scene next to `root`: limbs and the contact shadow. */
  readonly world = new THREE.Group();
  look =new THREE.Vector3(0, 2, 12);
  callTarget: THREE.Vector3 | null = null;
  grabbedBy = new Set<number>();
  grabTarget = new THREE.Vector3();
  twist = 0;
  private brainT = 0;
  /** Desired walking velocity (x, z) applied in preStep(). */
  desired = new THREE.Vector2();
  /** Current idle behaviour. */
  emote: { kind: 'none' | 'look' | 'dance' | 'stretch' | 'sleep' | 'cower' | 'chat' | 'hobby'; t: number } = { kind: 'none', t: 0 };
  private idleT = 0;
  private flinchCd = 0;
  private walkPhase = 0;
  /** Soft-body secondary motion: offset + velocity of the visual relative to the physics body. */
  private jel = { p: new THREE.Vector3(), v: new THREE.Vector3() };
  /** Another creature this one is chatting with (set by the society/chat layer). */
  chatWith: Creature | null = null;
  private walkTarget = new THREE.Vector3();
  private walking = false;
  private yaw = 0;
  private sway = 0;
  private squash = 0;
  private squashV = 0;
  private lastVel = new THREE.Vector3();
  private accel = new THREE.Vector3();
  private blinkT = rand(2, 5);
  private blink = 0;
  private wave = 0;
  private mouthOpen = 0;
  private grounded = false;
  private supportY = 0;
  private stillT = 0;
  private standFrom = 0;
  private standTo = 0;
  private recoverFrom = new THREE.Quaternion();
  private hooks: CreatureHooks;
  private tmpQ = new THREE.Quaternion();
  private zero = new THREE.Vector3();
  impactSpeed = 0;

  constructor(spec: CreatureSpec, hooks: CreatureHooks) {
    this.spec = spec;
    this.hooks = hooks;
    this.identity = identityOf(spec.label);
    this.name = nameFor(this.identity);
    this.color = spec.color.clone();
    this.shape = spec.body;
    this.anatomy = spec.body.anatomy;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.shape.positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(this.shape.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(this.shape.indices, 1));
    if (this.shape.normals) geo.setAttribute('normal', new THREE.BufferAttribute(this.shape.normals, 3));
    else geo.computeVertexNormals();
    geo.computeBoundingSphere();

    // Part of the photo is kept "unlit" (emissive) so the creature keeps the real object's look;
    // the rest is lit by the camera-estimated light. Sticker = almost pure photo.
    this.mat = new THREE.MeshPhysicalMaterial({
      map: spec.texture, emissiveMap: spec.texture, emissive: new THREE.Color(1, 1, 1),
      roughness: 0.45, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.35,
    });
    this.mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.uniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime; uniform float uJig; uniform vec4 uPoke;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float jw = sin(uTime*17.0 + dot(position, vec3(3.1, 2.3, 1.7))) * uJig;
          transformed += objectNormal * jw * 0.06;
          float pd = distance(position.xy, uPoke.xy);
          transformed -= objectNormal * uPoke.w * exp(-pd*pd / 0.05) * step(0.0, position.z);`);
    };
    this.setPhotoMix(0.88);
    // a cut creature shows its inside on the cut face (second material group)
    const cap = this.shape.capStart;
    if (cap !== undefined && cap < this.shape.indices.length) {
      geo.addGroup(0, cap, 0);
      geo.addGroup(cap, this.shape.indices.length - cap, 1);
    }
    this.body = new THREE.Mesh(geo, cap !== undefined ? [this.mat, spec.capMaterial ?? this.mat] : this.mat);
    this.body.castShadow = true;
    this.body.receiveShadow = true;
    this.visual.add(this.body);
    this.root.add(this.visual);

    // googly eyes, oriented along the surface normal
    const R = this.anatomy.eyeR;
    const baseGeo = new THREE.CylinderGeometry(R, R * 1.02, R * 0.16, 40, 1);
    baseGeo.rotateX(Math.PI / 2);
    const pupilGeo = new THREE.CylinderGeometry(R * 0.52, R * 0.52, R * 0.06, 32, 1);
    pupilGeo.rotateX(Math.PI / 2);
    const domeGeo = new THREE.SphereGeometry(R * 0.98, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2);
    domeGeo.rotateX(Math.PI / 2);
    for (const [ei, e] of this.anatomy.eyes.entries()) {
      const group = new THREE.Group();
      const base = new THREE.Mesh(baseGeo, EYE_BASE_MAT);
      const pupil = new THREE.Mesh(pupilGeo, PUPIL_MAT);
      const dome = new THREE.Mesh(domeGeo, DOME_MAT);
      dome.scale.z = 0.5; dome.position.z = R * 0.08; dome.renderOrder = 2;
      pupil.position.z = R * 0.11;
      base.castShadow = true;
      group.add(base, pupil, dome);
      this.visual.add(group);
      // surface slope at the eye (for orientation)
      const gr = this.shape.eyeGrads[ei] ?? { x: 0, y: 0 };
      this.eyes.push({ group, pupil, base: new THREE.Vector3(e.x, e.y, e.z), grad: new THREE.Vector2(gr.x, gr.y), p: new THREE.Vector2(), v: new THREE.Vector2() });
    }
    // mouth: a closed smile, or an open mouth with a tongue when excited
    // eyebrows: the quickest way to read a mood
    const browGeo = new THREE.CapsuleGeometry(R * 0.085, R * 0.62, 4, 8);
    browGeo.rotateZ(Math.PI / 2);
    for (let i = 0; i < this.eyes.length; i++) {
      const b = new THREE.Mesh(browGeo, SMILE_MAT);
      this.brows.push(b); this.visual.add(b);
    }
    this.smile = new THREE.Mesh(new THREE.TorusGeometry(R * 0.42, R * 0.07, 8, 28, Math.PI * 0.8), SMILE_MAT);
    this.smile.rotation.z = Math.PI + Math.PI * 0.1;
    this.mouthOpenMesh = new THREE.Group();
    const cavity = new THREE.Mesh(new THREE.CircleGeometry(R * 0.5, 28, Math.PI, Math.PI), MOUTH_MAT);
    const tongue = new THREE.Mesh(new THREE.SphereGeometry(R * 0.24, 16, 10), TONGUE_MAT);
    tongue.scale.set(1.3, 0.6, 0.3); tongue.position.set(0, -R * 0.36, 0.005);
    this.mouthOpenMesh.add(cavity, tongue);
    this.visual.add(this.smile, this.mouthOpenMesh);

    const size = Math.max(this.shape.bounds.maxX - this.shape.bounds.minX, this.shape.bounds.maxY - this.shape.bounds.minY);
    const legR = clamp(size * 0.026, 0.024, 0.055);
    for (let i = 0; i < 2; i++) {
      const leg = new Limb('leg', legR);
      const arm = new Limb('arm', legR * 0.8);
      this.legs.push(leg); this.arms.push(arm);
      this.limbs.add(leg.group, arm.group);
      this.feet.push({ planted: new THREE.Vector3(), from: new THREE.Vector3(), to: new THREE.Vector3(), t: 0, stepping: false });
    }
    this.limbs.visible = false;

    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: BLOB_TEX, transparent: true, depthWrite: false, opacity: 0 }));
    this.blob.rotation.x = -Math.PI / 2;
    this.blob.renderOrder = 1;
    this.world.add(this.limbs, this.blob);

    for (let i = 0; i < 3; i++) {
      const s = new THREE.Mesh(STAR_GEO, STAR_MAT);
      s.scale.setScalar(0.08);
      s.castShadow = true;
      this.stars.add(s);
    }
    this.stars.visible = false;
    this.root.add(this.stars);

    this.root.position.copy(spec.at);
    this.body.scale.z = this.inflate;
  }

  private setPhotoMix(e: number) {
    this.mat.emissiveIntensity = e;
    this.mat.color.setScalar(1 - e * 0.85);
  }

  get bodySize() {
    const b = this.shape.bounds;
    return Math.max(b.maxX - b.minX, b.maxY - b.minY) * this.userScale;
  }
  private get footDrop() { return -(this.shape.bounds.minY + 0.02) + (this.anatomy.hips.length ? this.anatomy.legLen * 0.92 : 0); }

  /** Pieces of a sliced creature live a short, dramatic life. */
  life = Infinity;
  /** 'runner': the half with legs panics and runs; 'flopper': the half with eyes lies there, confused. */
  piece: 'runner' | 'flopper' | null = null;
  private panicT = 0;

  /** Bring a slice of a creature to life immediately, flying apart from the cut. */
  spawnPiece(physics: Physics, vel: THREE.Vector3, spin: THREE.Vector3, mode: 'runner' | 'flopper') {
    this.piece = mode;
    this.inflate = 1; this.body.scale.z = 1; this.grow = 1;
    this.limbs.visible = true;
    this.life = mode === 'runner' ? 7 : 8;
    this.panicT = mode === 'runner' ? 4.5 : 0;
    const p = this.root.position, q = this.root.quaternion;
    this.rb = physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setLinearDamping(0.15).setAngularDamping(1.0).setCcdEnabled(true));
    this.buildCollider(physics);
    this.rb.setLinvel(vel, true);
    this.rb.setAngvel(spin, true);
    this.setState('flying');
    this.impactSpeed = 0;
    if (mode === 'runner') this.pace = 2.6;
  }
  get alive() { return this.state !== 'sticker' && this.state !== 'dead'; }

  setState(s: CreatureState) { if (s !== this.state) { this.state = s; this.stateT = 0; } }

  // ---------- life ----------

  /** Starts the "stand up": legs grow and lift the body off the spot the object stood on. */
  awaken(_physics: Physics) {
    this.inflate = 1;
    this.body.scale.z = 1;
    this.limbs.visible = true;
    this.grow = 0;
    this.standFrom = this.root.position.y;
    this.standTo = Math.max(this.root.position.y, this.floorY + this.footDrop * this.userScale + 0.02);
    const p = this.root.position;
    for (const [i, h] of this.anatomy.hips.entries()) this.feet[i].planted.set(p.x + h.x, this.floorY, p.z + 0.05);
    this.setState('standing');
  }

  private createBody(physics: Physics) {
    const p = this.root.position;
    const desc = RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y + 0.01, p.z)
      .setLinearDamping(0.15).setAngularDamping(1.2).setCcdEnabled(true);
    this.rb = physics.world.createRigidBody(desc);
    this.buildCollider(physics);
    this.rb.setEnabledRotations(false, false, false, true);
    this.rb.setLinvel({ x: 0, y: 4.2, z: 0.3 }, true);
    this.setState('alive');
    this.brainT = rand(0.6, 1.4);
    this.hooks.onChirp(this, 'hello');
    this.wave = 1.4;
  }

  private buildCollider(physics: Physics) {
    if (!this.rb) return;
    if (this.col) physics.world.removeCollider(this.col, false);
    const s = this.userScale;
    const pos = this.shape.positions;
    const pts: number[] = [];
    const stride = Math.max(1, Math.floor(pos.length / 3 / 220));
    for (let i = 0; i < pos.length / 3; i += stride) pts.push(pos[i * 3] * s, pos[i * 3 + 1] * s, pos[i * 3 + 2] * s);
    const drop = this.footDrop * s;
    for (const h of this.anatomy.hips) for (const dz of [-0.1, 0.18]) pts.push(h.x * s, -drop, dz * s);
    const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(pts)) ?? RAPIER.ColliderDesc.ball(this.bodySize * 0.4);
    // real friction (no ice-skating on landings); walking is applied every physics substep in
    // preStep(), so friction never fights it
    desc.setDensity(1).setFriction(0.75).setRestitution(0.22);
    this.col = physics.world.createCollider(desc, this.rb);
    this.colScale = s;
  }

  setScale(s: number) {
    this.userScale = clamp(s, 0.35, 3.4);
    this.colDirty = 0.12;
  }

  jiggle(a: number) { this.uniforms.uJig.value = Math.min(1.2, this.uniforms.uJig.value + a); }

  poke(worldPoint: THREE.Vector3, strength = 0.12) {
    const local = this.body.worldToLocal(worldPoint.clone());
    this.uniforms.uPoke.value.set(local.x, local.y, 0, strength);
    this.jiggle(0.5);
    this.hooks.onChirp(this, 'giggle');
    if (this.rb && this.state === 'alive') {
      const dir = Math.sign(this.root.position.x - worldPoint.x) || 1;
      this.rb.applyImpulse({ x: dir * 2 * this.mass(), y: 4.6 * this.mass(), z: 0 }, true);
    }
    this.emote = { kind: 'none', t: 0 };
  }

  /** Called every physics substep: walking velocity is applied here so friction can't fight it. */
  preStep() {
    // friction depends on what the legs do: grippy when standing/landing, slippery while the legs
    // are stepping (the stepping itself provides the traction we fake with velocity)
    const walking = this.state === 'alive' && this.grounded && this.desired.lengthSq() > 0.0025;
    const mu = walking ? 0.04 : 0.75;
    if (this.col && this.friction !== mu) { this.col.setFriction(mu); this.friction = mu; }
    if (!this.rb || this.state !== 'alive' || !this.grounded) return;
    const v = this.rb.linvel();
    const k = walking ? 0.5 : 0.25;
    this.rb.setLinvel({ x: v.x + (this.desired.x - v.x) * k, y: v.y, z: v.z + (this.desired.y - v.z) * k }, true);
  }
  private friction = 0.75;

  /**
   * What the creature perceives about the nearest hand, set by the app each frame:
   * distance in body radii, hand speed (px/s), and its pose.
   */
  /** World x of the nearest hand (upset creatures keep away from it). */
  awayFrom: number | null = null;

  sense(near: number, speed: number, pose: string, handX: number | null = null) {
    this.awayFrom = near < 4 ? handX : null;
    if (this.state !== 'alive') return;
    this.flinchCd -= 1 / 60;
    if (near < 2.4 && speed > 1300 && this.flinchCd <= 0) {
      // something big is coming fast: flinch and hop away
      this.flinchCd = 1.2;
      this.squashV -= 6;
      this.hooks.onChirp(this, 'scared');
      if (this.rb && this.grounded) this.rb.applyImpulse({ x: (Math.random() < 0.5 ? -1 : 1) * 2.2 * this.mass(), y: 5.5 * this.mass(), z: 0.5 * this.mass() }, true);
      this.emote = { kind: 'none', t: 0 };
    } else if (pose === 'fist' && near < 2.6) {
      if (this.emote.kind !== 'cower') { this.emote = { kind: 'cower', t: 1.2 }; this.hooks.onChirp(this, 'scared'); }
      else this.emote.t = Math.max(this.emote.t, 0.4);
    }
    this.idleT = near < 3 ? 0 : this.idleT;
  }

  mass() { return this.rb ? this.rb.mass() : 1; }

  grab(slot: number) {
    this.grabbedBy.add(slot);
    if (this.state !== 'grabbed') {
      this.twist = this.yaw;
      this.setState('grabbed');
      this.rb?.setGravityScale(0, true);
      this.rb?.setEnabledRotations(false, false, false, true);
      this.hooks.onChirp(this, 'scared');
      this.jiggle(0.4);
    }
  }

  release(slot: number, vel: THREE.Vector3) {
    this.grabbedBy.delete(slot);
    if (this.grabbedBy.size > 0 || !this.rb) return;
    // set down gently while it was upset or knocked about: that's help, and it notices
    if (vel.length() < 2.5 && (this.mood < -0.1 || this.hitT > 0)) this.helped = true;
    this.rb.setGravityScale(1, true);
    this.rb.setEnabledRotations(true, true, true, true);
    this.rb.setLinvel(vel, true);
    const spin = clamp(vel.length() * 0.6, 0, 12);
    this.rb.setAngvel({ x: rand(-1, 1) * spin * 0.5, y: rand(-1, 1) * spin * 0.3, z: -Math.sign(vel.x || 1) * spin }, true);
    this.setState('flying');
    if (vel.length() > 6) this.hooks.onChirp(this, 'scared');
  }

  /** Hit by a hand: flies off with the hand's own velocity, and takes it personally. */
  knock(vel: THREE.Vector3) {
    if (!this.rb || this.state === 'grabbed' || this.state === 'standing') return;
    this.rb.setEnabledRotations(true, true, true, true);
    this.rb.setLinvel(vel, true);
    const spin = clamp(vel.length() * 0.7, 2, 14);
    this.rb.setAngvel({ x: rand(-0.5, 0.5) * spin, y: rand(-0.3, 0.3) * spin, z: -Math.sign(vel.x || 1) * spin }, true);
    this.setState('flying');
    this.impactSpeed = 0;
    this.hitT = 2.5;
    this.helped = false;
    this.mood = Math.max(-1, this.mood - 0.3);
    this.jiggle(0.8); this.squashV -= 8;
    this.hooks.onChirp(this, 'scared');
  }

  /** Petting and other kindness. */
  cheer(amount: number) {
    this.mood = Math.min(1, this.mood + amount);
    if (amount >= 0.2) this.hooks.onMood?.(this, 'happy');
  }

  wind(strength: number, dt: number) {
    if (!this.rb || this.state === 'grabbed') return;
    const m = this.mass();
    this.rb.applyImpulse({ x: rand(-0.3, 0.3) * strength * m * dt * 10, y: strength * m * dt * 6, z: -strength * m * dt * 22 }, true);
    if (this.state === 'alive' && strength > 0.6 && Math.random() < dt * 2) {
      this.rb.setEnabledRotations(true, true, true, true);
      this.setState('flying');
    }
  }

  destroy(physics: Physics) {
    this.setState('dead');
    if (this.rb) physics.world.removeRigidBody(this.rb);
    this.rb = undefined; this.col = undefined;
    this.root.removeFromParent();
    this.world.removeFromParent();
    this.body.geometry.dispose();
    this.mat.dispose();
  }

  // ---------- per frame ----------

  private castDown(physics: Physics, maxDist: number): number | null {
    if (!this.rb) return null;
    const p = this.rb.translation();
    const hit = physics.world.castRay(new RAPIER.Ray({ x: p.x, y: p.y, z: p.z }, { x: 0, y: -1, z: 0 }), maxDist, true, undefined, undefined, undefined, this.rb);
    return hit ? hit.timeOfImpact : null;
  }

  update(dt: number, t: number, physics: Physics, stage: Stage) {
    this.stateT += dt;
    this.uniforms.uTime.value = t;
    this.uniforms.uJig.value *= Math.exp(-3.5 * dt);
    this.uniforms.uPoke.value.w *= Math.exp(-6 * dt);
    this.floorY = stage.floorY;

    if (this.state === 'sticker') {
      this.body.scale.z = Math.max(0.04, this.inflate);
      // grow like a balloon, keeping the base planted where the object stood
      const g = 1 + ((this.spec.growTo ?? 1) - 1) * this.inflate * this.inflate;
      this.userScale = g;
      this.visual.scale.setScalar(g);
      this.root.position.y = this.spec.at.y + this.shape.bounds.minY * (1 - g);
      this.setPhotoMix(0.88 - 0.4 * this.inflate);
      this.updateFace(dt, t);
      this.updateBlob(this.root.position.y + this.shape.bounds.minY * g);
      return;
    }
    if (this.state === 'standing') {
      const k = clamp(this.stateT / STAND_TIME, 0, 1);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.root.position.y = this.standFrom + (this.standTo - this.standFrom) * e;
      this.grow = Math.max(0.05, e);
      this.grounded = true; this.supportY = this.floorY;
      this.visual.scale.set(this.userScale * (1 + Math.sin(k * Math.PI) * 0.06), this.userScale * (1 - Math.sin(k * Math.PI) * 0.05), this.userScale);
      this.setPhotoMix(0.48 - 0.1 * k);
      this.updateFace(dt, t);
      this.updateLimbs(dt, t);
      this.updateBlob(this.floorY + this.footDrop * this.userScale);
      if (k >= 1) this.createBody(physics);
      return;
    }
    if (!this.rb) return;
    this.life -= dt; // pieces of a sliced creature expire in any state
    this.setPhotoMix(0.38);
    if (this.colDirty > 0) {
      this.colDirty -= dt;
      if (this.colDirty <= 0 && Math.abs(this.colScale - this.userScale) > 0.02) this.buildCollider(physics);
    }
    this.grow = Math.min(1, this.grow + dt * 2.2);

    const p = this.rb.translation();
    const v = this.rb.linvel();
    const vel = new THREE.Vector3(v.x, v.y, v.z);
    this.accel.copy(vel).sub(this.lastVel).divideScalar(Math.max(dt, 1e-3));
    const dv = vel.clone().sub(this.lastVel);
    if (dv.length() > 4.5 && this.state !== 'grabbed') {
      this.impactSpeed = Math.max(this.impactSpeed, dv.length());
      this.squashV -= Math.min(10, dv.length() * 0.9);
      this.jiggle(Math.min(1, dv.length() * 0.08));
      this.hooks.onLand(this, dv.length());
      if (this.hitT > 0 && dv.length() > 5) {
        // crashed into something because the human hit it: OUCH, and now it's upset
        this.mood = Math.max(-1, this.mood - 0.25);
        this.hitT = Math.min(this.hitT, 0.35); // one or two "ouch"es per hit, not one per bounce
        this.hooks.onChirp(this, 'ouch');
        this.hooks.onMood?.(this, 'angry');
      }
    }
    this.hitT = Math.max(0, this.hitT - dt);
    this.mood += (0 - this.mood) * (1 - Math.exp(-0.025 * dt));
    if (this.mood < -0.45 && this.state === 'alive') {
      this.steamT -= dt;
      if (this.steamT <= 0) { this.steamT = rand(0.8, 1.6); this.hooks.onMood?.(this, 'angry'); if (Math.random() < 0.4) this.hooks.onChirp(this, 'angry'); }
    }
    this.lastVel.copy(vel);

    const s = this.userScale;
    const drop = this.footDrop * s;
    const below = this.castDown(physics, drop + 0.3);
    this.grounded = below !== null && below < drop + 0.12;
    this.supportY = below !== null ? p.y - below : this.floorY;

    switch (this.state) {
      case 'alive': this.brain(dt, t, stage); break;
      case 'grabbed': {
        const tv = this.grabTarget.clone().sub(new THREE.Vector3(p.x, p.y, p.z)).multiplyScalar(14);
        if (tv.length() > 30) tv.setLength(30);
        this.rb.setLinvel(tv, true);
        this.sway += (clamp(-tv.x * 0.04, -0.6, 0.6) - this.sway) * damp(10, dt);
        this.yaw += (this.twist - this.yaw) * damp(10, dt);
        this.rb.setRotation(this.tmpQ.setFromEuler(new THREE.Euler(0, this.yaw, this.sway)), true);
        this.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
        if (Math.random() < dt * 0.6) this.hooks.onChirp(this, 'scared');
        break;
      }
      case 'flying': {
        const speed = vel.length();
        const w = this.rb.angvel();
        const spin = Math.hypot(w.x, w.y, w.z);
        if (this.stateT > 0.35 && speed < 1.4 && spin < 2.5) this.stillT += dt; else this.stillT = 0;
        // rocking on an odd-shaped body can last forever: give up and stand up after a while
        if (this.stillT > 0.2 || (this.stateT > 3.5 && this.grounded)) {
          this.stillT = 0;
          const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.root.quaternion);
          if (up.y > 0.9) this.toAlive();
          else if (this.impactSpeed > 7) { this.setState('dizzy'); this.hooks.onChirp(this, 'dizzy'); }
          else this.startRecover();
        }
        break;
      }
      case 'dizzy':
        this.stars.visible = true;
        if (this.stateT > 1.7) { this.stars.visible = false; this.startRecover(); }
        break;
      case 'recover': {
        const k = clamp(this.stateT / 0.45, 0, 1);
        const q = this.recoverFrom.clone().slerp(new THREE.Quaternion(), k * k * (3 - 2 * k));
        this.rb.setRotation(q, true);
        this.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
        if (k >= 1) this.toAlive();
        break;
      }
    }

    if (p.y < this.floorY - 4 || Math.abs(p.x) > stage.halfW + 3 || Math.abs(p.z) > stage.halfDepth + 3) {
      this.rb.setTranslation({ x: 0, y: this.floorY + 5, z: 0 }, true);
      this.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
    }

    const rp = this.rb.translation(), rq = this.rb.rotation();
    this.root.position.set(rp.x, rp.y, rp.z);
    this.root.quaternion.set(rq.x, rq.y, rq.z, rq.w);

    this.squashV += (-this.squash * 160 - this.squashV * 9) * dt;
    this.squash += this.squashV * dt;
    const fall = this.state === 'flying' ? clamp(Math.abs(vel.y) * 0.015, 0, 0.18) : 0;
    const sq = clamp(this.squash * 0.06, -0.35, 0.35);
    const sleeping = this.emote.kind === 'sleep';
    const breathe = this.state === 'alive' ? Math.sin(t * (sleeping ? 1.6 : 3) + this.id) * (sleeping ? 0.03 : 0.012) : 0;
    const stretch = this.emote.kind === 'stretch' ? Math.sin((1 - this.emote.t / 1.3) * Math.PI) * 0.14 : 0;
    const cower = this.emote.kind === 'cower' ? 0.12 : 0;
    this.visual.scale.set(
      s * (1 - sq * 0.6 - fall * 0.5 - stretch * 0.3 + cower * 0.5) * this.deform.x,
      s * (1 + sq + fall + breathe + stretch - cower) * this.deform.y,
      s * (1 - sq * 0.6));

    // soft-body secondary motion: the body lags behind accelerations and wobbles back
    const accLocal = this.accel.clone().applyQuaternion(this.root.quaternion.clone().invert());
    if (accLocal.length() > 60) accLocal.setLength(60);
    const J = this.jel, size = this.bodySize;
    J.v.addScaledVector(J.p, -240 * dt).addScaledVector(J.v, -11 * dt).addScaledVector(accLocal, -0.0016 * size * dt * 60);
    J.p.addScaledVector(J.v, dt);
    if (J.p.length() > size * 0.12) J.p.setLength(size * 0.12);
    // bouncy stride: a little hop per step, leaning into the walk
    const spd = Math.hypot(this.desired.x, this.desired.y);
    const bounce = this.state === 'alive' && this.grounded && spd > 0.1 ? Math.abs(Math.sin(this.walkPhase * Math.PI)) * size * 0.05 : 0;
    const dance = this.emote.kind === 'dance' ? Math.abs(Math.sin(t * 7)) * size * 0.06 : 0;
    // pastimes move the whole body
    let hx = 0, hy = 0, hrx = 0, hrz = 0, hsq = 0;
    const ht = this.hobbyT, in01 = Math.min(1, ht / 0.4) * Math.min(1, Math.max(0, this.emote.t) / 0.4);
    switch (this.emote.kind === 'hobby' ? this.hobby : null) {
      case 'sip': hrx = -0.24 * in01; break;
      case 'tick': hy = Math.abs(Math.sin(ht * Math.PI * 2)) * size * 0.045; hrz = Math.sin(ht * Math.PI * 2) * 0.06; break;
      case 'buzz': hx = Math.sin(t * 95) * size * 0.014 * (Math.sin(ht * 7.8) > 0 ? 1 : 0.15); break;
      case 'roll': hrz = -(ht / 1.0) * Math.PI * 2; break;
      case 'workout': hsq = Math.max(0, Math.sin(ht * Math.PI * 2 / 0.6)) * 0.12; break;
      case 'sunbathe': hrx = -0.16 * in01; break;
      case 'peek': hrz = Math.sin(ht * 2.4) * 0.2 * in01; break;
      case 'read': hrx = 0.1 * in01 + Math.sin(ht * 3) * 0.02; break;
      case 'selfie': hrz = 0.12 * in01; break;
      case 'type': hy = Math.abs(Math.sin(t * 18)) * size * 0.008; break;
    }
    this.visual.position.set(J.p.x + hx, J.p.y + bounce + dance + hy, J.p.z);
    this.visual.rotation.set(J.p.z * 1.4 + (spd > 0.1 ? 0.08 : 0) + hrx, 0, -J.p.x * 1.6 - this.desired.x * 0.04 + hrz);
    if (hsq) { this.visual.scale.y *= 1 - hsq; this.visual.scale.x *= 1 + hsq * 0.5; }

    if (this.stars.visible) {
      const top = this.shape.bounds.maxY * s + 0.18;
      this.stars.children.forEach((c, i) => {
        const a = t * 5 + (i / 3) * Math.PI * 2;
        c.position.set(Math.cos(a) * this.bodySize * 0.35, top, Math.sin(a) * this.bodySize * 0.35);
        c.rotation.set(0, t * 6, t * 3);
      });
    }
    this.updateFace(dt, t);
    this.updateLimbs(dt, t);
    this.updateBlob(rp.y - drop);
  }

  /** Contact shadow: darker and tighter the closer the feet are to the floor. */
  private updateBlob(feetY: number) {
    const h = Math.max(0, feetY - this.floorY);
    const w = this.bodySize * (this.state === 'sticker' ? 0.75 : 0.62) * (1 + h * 0.35);
    this.blob.position.set(this.root.position.x, this.floorY + 0.004, this.root.position.z + 0.05);
    this.blob.scale.set(w, w * 0.55, 1);
    const near = this.state === 'sticker' ? 0.55 : 0.9;
    (this.blob.material as THREE.MeshBasicMaterial).opacity = near * Math.exp(-h * 1.4);
  }

  private toAlive() {
    if (!this.rb) return;
    this.rb.setEnabledRotations(false, false, false, true);
    this.rb.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    this.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.stars.visible = false;
    this.setState('alive');
    this.brainT = rand(0.3, 1);
    this.impactSpeed = 0;
    if (this.helped) {
      // you helped it back onto its feet
      this.helped = false;
      this.mood = Math.min(1, Math.max(0.1, this.mood + 0.7));
      this.hooks.onChirp(this, 'thanks');
      this.hooks.onMood?.(this, 'happy');
      this.wave = 1.6;
    }
  }

  private startRecover() {
    if (!this.rb) return;
    const q = this.rb.rotation();
    this.recoverFrom.set(q.x, q.y, q.z, q.w);
    this.rb.setEnabledRotations(false, false, false, true);
    this.rb.applyImpulse({ x: 0, y: 4.6 * this.mass(), z: 0 }, true);
    this.setState('recover');
    this.impactSpeed = 0;
  }

  /** A goal set from outside (the society layer): walk here. Cleared on arrival. */
  goal: THREE.Vector3 | null = null;
  /** Speed multiplier (panic run, excitement). */
  pace = 1;

  private brain(dt: number, t: number, stage: Stage) {
    if (!this.rb) return;
    const p = this.rb.translation();
    if (this.piece === 'flopper') {
      // no legs: lie there, eyes darting around, mouth open in disbelief
      this.desired.set(0, 0);
      if (this.emote.kind !== 'look') this.emote = { kind: 'look', t: 99 };
      this.yaw += (Math.sin(t * 2.3 + this.id) * 0.4 - this.yaw) * damp(3, dt);
      this.rb.setRotation(this.tmpQ.setFromEuler(new THREE.Euler(0, this.yaw, Math.sin(t * 9) * 0.05)), true);
      return;
    }
    if (this.panicT > 0) {
      // the legs run around in a panic, changing direction every moment
      this.panicT -= dt;
      this.brainT -= dt;
      if (this.brainT <= 0 || !this.goal) {
        this.brainT = rand(0.35, 0.8);
        this.goal = new THREE.Vector3(clamp(p.x + rand(-2.5, 2.5), -stage.halfW + 0.6, stage.halfW - 0.6), 0, clamp(p.z + rand(-1.5, 1.5), -1.6, 1.6));
        if (Math.random() < 0.4) this.hooks.onChirp(this, 'scared');
      }
      if (this.panicT <= 0) { this.goal = null; this.pace = 1; this.emote = { kind: 'sleep', t: 99 }; }
    }
    this.brainT -= dt;
    this.idleT += dt;
    if (!this.callTarget) this.calledT = 0;
    { const lv = this.rb.linvel(); if (this.grounded) this.walked += Math.hypot(lv.x, lv.z) * dt; }
    if (this.emote.t > 0) { this.emote.t -= dt; if (this.emote.t <= 0) this.emote = { kind: 'none', t: 0 }; }
    if (this.emote.kind !== 'hobby') this.hobby = null;
    else this.hobbyTick(dt);
    const busy = this.emote.kind === 'dance' || this.emote.kind === 'stretch' || this.emote.kind === 'cower' || this.emote.kind === 'sleep' || this.emote.kind === 'hobby';
    const upset = this.mood < -0.35;
    if (upset && this.awayFrom !== null && Math.abs(this.awayFrom - p.x) < 3) {
      // upset: keep away from the human's hand
      this.walkTarget.set(clamp(p.x - Math.sign(this.awayFrom - p.x || 1) * 2.5, -stage.halfW + 0.8, stage.halfW - 0.8), 0, clamp(p.z - 0.4, -1.6, 1.6));
      this.walking = true;
    } else if (this.callTarget && !upset && this.calledT < 2.5) {
      // "come here": run over and say hi — then get on with life (a resting open hand is not a leash)
      this.walkTarget.set(clamp(this.callTarget.x, -stage.halfW + 0.8, stage.halfW - 0.8), 0, clamp(this.callTarget.z, -1.5, 1.5));
      this.walking = Math.abs(this.walkTarget.x - p.x) > 0.5;
      if (!this.walking) this.calledT += dt;
      if (this.emote.kind === 'sleep') this.emote = { kind: 'none', t: 0 };
    } else if (this.goal) {
      this.walkTarget.set(clamp(this.goal.x, -stage.halfW + 0.6, stage.halfW - 0.6), 0, clamp(this.goal.z, -1.8, 1.8));
      this.walking = true;
    } else if (this.brainT <= 0 && !busy && !this.chatWith) {
      // idle life: a creature with a life of its own — it roams around, does what its kind
      // enjoys (a mug sips, a watch ticks, a phone takes selfies), looks around, dances, naps rarely
      this.brainT = rand(1.0, 2.8);
      const r = Math.random();
      if (this.idleT > 45 && r < 0.2) { this.emote = { kind: 'sleep', t: rand(4, 7) }; this.walking = false; }
      else if (r < 0.5 || !this.walking && r < 0.55) {
        // somewhere new, never just a step away; stroll or trot
        let x = 0, z = 0;
        for (let k = 0; k < 6; k++) {
          x = rand(-stage.halfW + 1, stage.halfW - 1); z = rand(-1.4, 1.6);
          if (Math.hypot(x - p.x, z - p.z) > 1.3) break;
        }
        this.walking = true; this.walkTarget.set(x, 0, z);
        this.pace = rand(0.85, 1.35); this.lastDist = Infinity; this.stuckT = 0;
      } else if (r < 0.78) this.startHobby();
      else if (r < 0.86) { this.walking = false; this.emote = { kind: 'look', t: rand(1.2, 2.4) }; }
      else if (r < 0.92) { this.walking = false; this.emote = { kind: 'dance', t: rand(2, 3.2) }; this.hooks.onChirp(this, 'happy'); }
      else if (r < 0.96) { this.walking = false; this.emote = { kind: 'stretch', t: 1.3 }; }
      else if (this.grounded) { this.rb.applyImpulse({ x: 0, y: rand(5, 7) * this.mass(), z: 0 }, true); this.hooks.onChirp(this, 'happy'); }
    }
    let vx = 0, vz = 0;
    if (this.walking && !busy) {
      const dx = this.walkTarget.x - p.x, dz = this.walkTarget.z - p.z;
      const d = Math.hypot(dx, dz);
      // blocked (a friend, a brick, the edge)? give up and pick something else
      if (d > this.lastDist - 0.003) this.stuckT += dt; else this.stuckT = 0;
      this.lastDist = d;
      if (this.stuckT > 1.4 && !this.goal && !this.callTarget) { this.walking = false; this.stuckT = 0; this.brainT = 0; }
      if (d < 0.25) { this.walking = false; if (this.goal) this.goal = null; this.pace = 1; }
      else {
        const sp = (1.5 / Math.pow(this.userScale, 0.25)) * (this.callTarget ? 1.5 : 1) * this.pace;
        // ease in/out of the target instead of stopping dead
        const ease = Math.min(1, d / 0.6);
        vx = (dx / d) * sp * ease; vz = (dz / d) * sp * ease;
      }
    }
    if (this.chatWith && this.chatWith.alive) {
      // face whoever we're talking to
      const o = this.chatWith.root.position;
      vx = 0; vz = 0; this.walking = false;
      this.yaw += (clamp((o.x - p.x) * 0.4, -0.6, 0.6) - this.yaw) * damp(4, dt);
    }
    this.desired.set(vx, vz);
    const speed = Math.hypot(vx, vz);
    // stride-synced gait phase (drives the bounce, legs and arm swing)
    this.walkPhase += (speed * dt) / Math.max(0.15, this.anatomy.legLen * this.userScale * 0.9);
    let yawTarget = clamp(vx * 0.28, -0.55, 0.55);
    if (this.emote.kind === 'look' || this.hobby === 'peek') yawTarget = Math.sin(t * 1.3 + this.id) * 0.6;
    if (this.emote.kind === 'dance') yawTarget = Math.sin(t * 7) * 0.35;
    if (this.hobby === 'spin') { this.yaw = this.hobbyT * Math.PI * 2 / 1.1; }
    else if (!this.chatWith) {
      // after a twirl, come back to the short way round
      if (Math.abs(this.yaw) > Math.PI) this.yaw = Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw));
      this.yaw += (yawTarget - this.yaw) * damp(5, dt);
    }
    const waddle = speed > 0.1 && this.grounded ? Math.sin(this.walkPhase * Math.PI) * 0.07 : this.emote.kind === 'dance' ? Math.sin(t * 7) * 0.12 : 0;
    this.rb.setRotation(this.tmpQ.setFromEuler(new THREE.Euler(0, this.yaw, waddle)), true);
  }
  private updateFace(dt: number, t: number) {
    const inflZ = this.body.scale.z;
    this.blinkT -= dt;
    if (this.blinkT <= 0) { this.blink = 0.12; this.blinkT = rand(2.5, 6); }
    this.blink = Math.max(0, this.blink - dt);
    const lid = this.emote.kind === 'sleep' || this.hobby === 'sunbathe' ? 0.1 : this.blink > 0 ? 0.15 : 1;
    const dizzy = this.state === 'dizzy';
    const R = this.anatomy.eyeR;
    const localLook = this.visual.worldToLocal(this.look.clone());
    const show = inflZ > 0.3;
    for (const [i, e] of this.eyes.entries()) {
      const ez = e.base.z * inflZ;
      e.group.position.set(e.base.x, e.base.y, ez + R * 0.04);
      // tilt with the surface (gentler while still flat)
      const n = new THREE.Vector3(-e.grad.x * inflZ * 0.6, -e.grad.y * inflZ * 0.6, 1).normalize();
      e.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      const pop = clamp((inflZ - 0.3) / 0.25, 0, 1);
      e.group.scale.set(pop, pop * lid * (this.state === 'grabbed' ? 1.12 : 1), pop);
      e.group.visible = show;
      // the loose pupil: spring toward the look target + gravity + body acceleration = googly
      const dir = localLook.clone().sub(e.group.position);
      const tx = dizzy ? Math.cos(t * 9 + i * Math.PI) * 0.8 : clamp(dir.x / (Math.abs(dir.z) + 1) * 2, -0.85, 0.85);
      const ty = dizzy ? Math.sin(t * 9 + i * Math.PI) * 0.8 : clamp(dir.y / (Math.abs(dir.z) + 1) * 2, -0.85, 0.85) - 0.15;
      const ax = -this.accel.x * 0.004, ay = -this.accel.y * 0.004 - 0.6;
      e.v.x += ((tx - e.p.x) * 80 + ax * 60 - e.v.x * 6) * dt;
      e.v.y += ((ty - e.p.y) * 80 + ay * 8 - e.v.y * 6) * dt;
      e.p.x += e.v.x * dt; e.p.y += e.v.y * dt;
      const l = e.p.length();
      if (l > 1) { e.p.divideScalar(l); const vn = e.v.dot(e.p); if (vn > 0) e.v.addScaledVector(e.p, -1.6 * vn); }
      e.pupil.position.set(e.p.x * R * 0.42, e.p.y * R * 0.42, R * 0.11);
    }
    const m = this.anatomy.mouth;
    const want = this.state === 'grabbed' || this.state === 'flying' || this.piece === 'flopper' ? 1 : this.state === 'dizzy' ? 0.6 : this.state === 'standing' ? 0.8 : 0;
    this.talkT = Math.max(0, this.talkT - dt);
    const speaking = this.talkT > 0 ? 0.35 + 0.65 * Math.abs(Math.sin(t * 15 + Math.sin(t * 4) * 2)) : 0;
    this.mouthOpen += (Math.max(want, speaking) - this.mouthOpen) * damp(this.talkT > 0 ? 25 : 10, dt);
    const mz = m.z * inflZ + 0.012;
    this.smile.position.set(m.x, m.y + R * 0.12, mz);
    this.mouthOpenMesh.position.set(m.x, m.y + R * 0.1, mz);
    this.mouthOpenMesh.scale.set(0.8 + this.mouthOpen * 0.3, Math.max(0.01, this.mouthOpen), 1);
    // mood on the face: frown when upset, eyebrows angry / worried / happy
    const md = this.mood;
    this.smile.rotation.z = md < -0.25 ? Math.PI * 0.1 : Math.PI + Math.PI * 0.1;
    if (md < -0.25) this.smile.position.y -= R * 0.32;
    this.eyes.forEach((e, i) => {
      const b = this.brows[i];
      if (!b) return;
      const side = e.base.x < m.x ? -1 : 1;
      const lift = md > 0.3 ? 0.18 : 0;
      b.position.set(e.base.x - side * R * 0.1, e.base.y + R * (1.12 + lift), e.base.z * inflZ + R * 0.28);
      // angry: inner ends down; worried (dizzy/scared): inner ends up; happy: gentle arch
      const ang = md < -0.25 ? -side * 0.5 : this.state === 'dizzy' || this.state === 'grabbed' ? side * 0.35 : side * -0.08;
      b.rotation.z = b.rotation.z + (ang - b.rotation.z) * damp(10, dt);
      b.visible = show && this.shape.hasMouth !== false;
    });
    const mouth = this.shape.hasMouth !== false;
    this.smile.visible = mouth && show && this.mouthOpen < 0.35;
    this.mouthOpenMesh.visible = mouth && show && this.mouthOpen >= 0.35;
  }

  private updateLimbs(dt: number, t: number) {
    const g = this.grow;
    if (g <= 0) return;
    const s = this.userScale * g;
    const a = this.anatomy;
    this.root.updateMatrixWorld(true);
    const vv = this.rb ? this.rb.linvel() : this.zero;
    const speed = Math.hypot(vv.x, vv.z);
    const legLen = a.legLen * s;
    const air = this.state !== 'standing' && (!this.grounded || this.state === 'grabbed' || this.state === 'flying' || this.state === 'dizzy' || this.state === 'recover');
    const bendFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.root.quaternion);
    const facing = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, this.yaw, 0));

    this.legs.forEach((l, i) => { l.group.visible = i < a.hips.length; });
    this.arms.forEach((l, i) => { l.group.visible = i < a.shoulders.length; });
    a.hips.forEach((h, i) => {
      const hip = this.visual.localToWorld(new THREE.Vector3(h.x, h.y, 0));
      const foot = this.feet[i];
      let target: THREE.Vector3;
      if (air) {
        const kick = this.state === 'grabbed' ? Math.sin(t * 22 + i * Math.PI) * 0.35 : Math.sin(t * 9 + i) * 0.15;
        target = this.visual.localToWorld(new THREE.Vector3(h.x + kick * a.legLen * 0.5, h.y - a.legLen * 0.88, 0.05 + kick * 0.1));
        foot.planted.copy(target); foot.stepping = false;
      } else {
        const groundY = this.state === 'standing' ? this.floorY : Math.max(this.supportY, hip.y - legLen * 0.98);
        const home = new THREE.Vector3(hip.x + vv.x * 0.12, groundY, hip.z + vv.z * 0.12 + 0.05);
        const other = this.feet[1 - i];
        const stride = legLen * 0.55 + 0.05;
        if (this.state !== 'standing') {
          if (!foot.stepping && !other.stepping && foot.planted.distanceTo(home) > stride) {
            foot.stepping = true; foot.t = 0; foot.from.copy(foot.planted);
            foot.to.copy(home).add(new THREE.Vector3(vv.x * 0.15, 0, vv.z * 0.15));
          }
          if (!foot.stepping && speed < 0.1 && foot.planted.distanceTo(home) > 0.04 && !other.stepping && Math.random() < dt * 4) {
            foot.stepping = true; foot.t = 0; foot.from.copy(foot.planted); foot.to.copy(home);
          }
        }
        if (foot.stepping) {
          foot.t += dt / 0.13;
          const k = Math.min(1, foot.t);
          foot.planted.lerpVectors(foot.from, foot.to, k);
          foot.planted.y = foot.from.y + (foot.to.y - foot.from.y) * k + Math.sin(k * Math.PI) * legLen * 0.3;
          if (k >= 1) { foot.stepping = false; foot.planted.y = foot.to.y; this.squashV -= 0.9; this.hooks.onStep(this); }
        }
        target = foot.planted.clone();
        target.y += this.legs[i].radius * s * 1.9; // ankle sits above the sole
      }
      this.legs[i].solve(hip, target, legLen, bendFwd, s, air ? this.root.quaternion : facing);
    });

    a.shoulders.forEach((sh, i) => {
      const root = this.visual.localToWorld(new THREE.Vector3(sh.x, sh.y, 0.02));
      const L = a.armLen;
      let hand: THREE.Vector3;
      if (this.state === 'grabbed' || this.state === 'flying' || this.panicT > 0) {
        const f = Math.sin(t * 24 + i * 2) * 0.35;
        hand = new THREE.Vector3(sh.x + sh.side * L * 0.55, sh.y + L * (0.7 + f), 0.15);
      } else if (this.state === 'dizzy') {
        hand = new THREE.Vector3(sh.x + sh.side * L * 0.8, sh.y - L * 0.4, 0.1);
      } else if (this.emote.kind === 'cower') {
        // hands over the head
        hand = new THREE.Vector3(sh.x * 0.3, sh.y + L * 0.9, 0.25);
      } else if (this.emote.kind === 'dance') {
        const up = Math.sin(t * 7 + i * Math.PI);
        hand = new THREE.Vector3(sh.x + sh.side * L * 0.5, sh.y + L * (0.3 + up * 0.55), 0.15);
      } else if (this.emote.kind === 'stretch') {
        hand = new THREE.Vector3(sh.x + sh.side * L * 0.3, sh.y + L * 0.95, 0.05);
      } else if (this.emote.kind === 'sleep') {
        hand = new THREE.Vector3(sh.x + sh.side * L * 0.2, sh.y - L * 0.85, 0.2);
      } else if (this.emote.kind === 'hobby' && this.hobby) {
        hand = this.hobbyHand(this.hobby, sh, L, t, a);
      } else if (this.chatWith) {
        // talking with the hands
        const g = Math.sin(t * 5 + i * 2) * 0.25;
        hand = new THREE.Vector3(sh.x + sh.side * L * 0.55, sh.y - L * 0.2 + g * L, 0.3);
      } else if (this.wave > 0 && sh.side === 1) {
        hand = new THREE.Vector3(sh.x + L * 0.45 + Math.sin(t * 16) * L * 0.25, sh.y + L * 0.75, 0.2 + Math.sin(t * 16) * 0.05);
      } else {
        const swing = this.walking ? Math.sin(t * 14 + i * Math.PI) * 0.35 : Math.sin(t * 2 + i) * 0.06;
        hand = new THREE.Vector3(sh.x + sh.side * L * 0.45, sh.y - L * 0.75, 0.12 + swing * L);
      }
      const handW = this.visual.localToWorld(hand);
      const bend = new THREE.Vector3(sh.side * 0.3, -1, -0.5).applyQuaternion(this.root.quaternion);
      this.arms[i].solve(root, handW, L * s, bend, s);
    });
    this.wave = Math.max(0, this.wave - dt);
  }

  sayHi() { this.wave = 1.6; this.hooks.onChirp(this, 'hello'); }

  /** Where a hand goes during a pastime (visual-local coordinates). */
  private hobbyHand(h: Hobby, sh: { x: number; y: number; side: -1 | 1 }, L: number, t: number, a: Anatomy): THREE.Vector3 {
    const s = sh.side, ht = this.hobbyT;
    const front = (a.mouth.z || 0.2) + 0.18;
    switch (h) {
      case 'sip': return s === 1 ? new THREE.Vector3(a.mouth.x + L * 0.15, a.mouth.y, front) : new THREE.Vector3(sh.x - L * 0.35, sh.y - L * 0.5, 0.1);
      case 'tick': { const ang = ht * Math.PI * 2 * (s === 1 ? 1 : 1 / 12) + (s === 1 ? 0 : 1.2); return new THREE.Vector3(sh.x + s * L * 0.25 + Math.sin(ang) * L * 0.6, sh.y + Math.cos(ang) * L * 0.6, 0.2); }
      case 'selfie': return s === 1 ? new THREE.Vector3(sh.x + L * 0.35, sh.y + L * 0.75, front + 0.2) : new THREE.Vector3(sh.x - L * 0.25, sh.y + L * 0.55 + Math.sin(t * 6) * 0.03, 0.25);
      case 'buzz': return new THREE.Vector3(sh.x + s * L * 0.55 + Math.sin(t * 60 + s) * 0.02, sh.y - L * 0.3, 0.15);
      case 'read': case 'type': {
        const tap = h === 'type' ? Math.max(0, Math.sin(t * 22 + s * 1.6)) * L * 0.12 : 0;
        return new THREE.Vector3(sh.x * 0.35 + s * L * 0.12, sh.y - L * 0.35 + tap, front + 0.1);
      }
      case 'sunbathe': return new THREE.Vector3(sh.x + s * L * 0.7, sh.y + L * 0.65, 0);
      case 'workout': { const up = Math.max(0, Math.sin(ht * Math.PI * 2 / 0.6)); return new THREE.Vector3(sh.x + s * L * (0.75 - up * 0.45), sh.y + L * (-0.2 + up * 0.95), 0.1); }
      case 'quack': return new THREE.Vector3(sh.x + s * L * 0.65, sh.y + Math.sin(t * 22) * L * 0.3, 0.05);
      case 'spin': case 'roll': return new THREE.Vector3(sh.x + s * L * 0.9, sh.y + L * 0.25, 0.05);
      default: return new THREE.Vector3(sh.x + s * L * 0.45, sh.y - L * 0.6, 0.15);
    }
  }

  /** Seconds into the current pastime. */
  hobbyT = 0;
  private static HOBBY: Record<Hobby, { dur: number; beat: number }> = {
    sip: { dur: 2.6, beat: 1.0 }, tick: { dur: 3.0, beat: 0.5 }, selfie: { dur: 2.4, beat: 1.4 }, buzz: { dur: 2.2, beat: 0.8 },
    read: { dur: 3.4, beat: 1.4 }, sunbathe: { dur: 3.2, beat: 9 }, roll: { dur: 2.0, beat: 1.0 }, workout: { dur: 3.0, beat: 0.6 },
    type: { dur: 2.8, beat: 0.7 }, quack: { dur: 2.4, beat: 0.8 }, spin: { dur: 1.1, beat: 9 }, peek: { dur: 2.6, beat: 9 },
  };

  /** Do something this kind of object enjoys. */
  startHobby(h?: Hobby) {
    const list = this.identity.hobbies;
    this.hobby = h ?? list[Math.floor(Math.random() * list.length)];
    this.hobbyT = 0; this.hobbyBeat = 0;
    this.walking = false;
    this.emote = { kind: 'hobby', t: Creature.HOBBY[this.hobby].dur };
    this.hooks.onHobby?.(this, this.hobby, 0);
  }

  private hobbyTick(dt: number) {
    if (!this.hobby) return;
    this.hobbyT += dt;
    const { beat } = Creature.HOBBY[this.hobby];
    const n = Math.floor(this.hobbyT / beat);
    if (n > this.hobbyBeat) {
      this.hobbyBeat = n;
      this.hooks.onHobby?.(this, this.hobby, n);
      // the bouncy ones hop on the beat
      if ((this.hobby === 'quack' || this.hobby === 'roll' || this.hobby === 'workout') && this.grounded && this.rb)
        this.rb.applyImpulse({ x: 0, y: (this.hobby === 'workout' ? 3.2 : 4.4) * this.mass(), z: 0 }, true);
    }
  }

  private talkT = 0;
  /** Animate the mouth as if speaking for a while. */
  talk(seconds: number) { this.talkT = Math.max(this.talkT, seconds); }

  /** Parts that pop off when shattered. */
  eyeGroups() { return this.eyes.map((e) => ({ group: e.group, radius: this.anatomy.eyeR, pupil: e.pupil })); }
  shoes() { return this.legs.map((l) => ({ obj: l.end as THREE.Object3D, radius: 2.2 })); }

  screenCircle(stage: Stage) {
    const c = stage.worldToScreen(this.root.position);
    const r = (this.bodySize * 0.5) / stage.unitsPerPx(this.root.position.z);
    return { x: c.x, y: c.y, r };
  }
}
