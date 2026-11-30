import * as THREE from 'three';
import type { Creature } from '../creature/creature';
import { RAPIER, type Physics } from '../world/physics';
import { rand } from '../util/math';

interface Piece {
  obj: THREE.Object3D;
  rb: RAPIER.RigidBody;
  life: number;
  max: number;
  lastV: THREE.Vector3;
  baseScale: THREE.Vector3;
  /** googly pupils keep rattling on the floor */
  pupil?: { mesh: THREE.Object3D; p: THREE.Vector2; v: THREE.Vector2; R: number };
}

const CLAY = new THREE.MeshStandardMaterial({ color: 0xece4d6, roughness: 0.95, side: THREE.BackSide });

/**
 * Breaks a creature into shell shards (Voronoi split of its surface triangles, seeded densely
 * around the hit), each a rigid body; the outside keeps the creature's photo texture, the
 * inside shows raw clay. Eyes and sneakers pop off as separate bouncy bodies.
 */
export class Shatter {
  pieces: Piece[] = [];
  onClink: (speed: number) => void = () => {};

  constructor(private scene: THREE.Scene, private physics: Physics) {}

  explode(c: Creature, hit: THREE.Vector3, swing: THREE.Vector3, withParts = true): number {
    c.root.updateMatrixWorld(true);
    c.world.updateMatrixWorld(true);
    const body = c.body;
    const geo = body.geometry;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
    const idx = geo.getIndex()!;
    const M = body.matrixWorld;
    const N = new THREE.Matrix3().getNormalMatrix(M);
    const wp: THREE.Vector3[] = [];
    for (let i = 0; i < pos.count; i++) wp.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(M));
    const size = c.bodySize;

    // seeds: dense near the hit, sparse elsewhere → small fragments where it was struck
    const K = Math.round(THREE.MathUtils.clamp(9 + size * 3, 9, 18));
    const seeds: THREE.Vector3[] = [];
    for (let k = 0; k < K; k++) {
      const near = k < K * 0.55;
      for (let tries = 0; tries < 30; tries++) {
        const v = wp[Math.floor(Math.random() * wp.length)];
        if (!near || v.distanceTo(hit) < size * 0.45 || tries === 29) { seeds.push(v.clone()); break; }
      }
    }
    const groups: number[][] = seeds.map(() => []);
    const tc = new THREE.Vector3();
    for (let t = 0; t < idx.count; t += 3) {
      const a = idx.getX(t), b = idx.getX(t + 1), cc = idx.getX(t + 2);
      tc.copy(wp[a]).add(wp[b]).add(wp[cc]).divideScalar(3);
      // jitter makes the crack lines irregular like real breaks
      tc.x += rand(-1, 1) * size * 0.04; tc.y += rand(-1, 1) * size * 0.04;
      let best = 0, bd = Infinity;
      seeds.forEach((s, i) => { const d = s.distanceToSquared(tc); if (d < bd) { bd = d; best = i; } });
      groups[best].push(a, b, cc);
    }

    const outerMat = (body.material as THREE.MeshPhysicalMaterial).clone();
    outerMat.onBeforeCompile = () => {};
    outerMat.side = THREE.FrontSide;
    for (const g of groups) {
      if (g.length < 3) continue;
      const centre = new THREE.Vector3();
      for (const i of g) centre.add(wp[i]);
      centre.divideScalar(g.length);
      const P = new Float32Array(g.length * 3), U = new Float32Array(g.length * 2), Nn = new Float32Array(g.length * 3);
      const nv = new THREE.Vector3();
      g.forEach((vi, k) => {
        P[k * 3] = wp[vi].x - centre.x; P[k * 3 + 1] = wp[vi].y - centre.y; P[k * 3 + 2] = wp[vi].z - centre.z;
        U[k * 2] = uv.getX(vi); U[k * 2 + 1] = uv.getY(vi);
        nv.fromBufferAttribute(nrm, vi).applyMatrix3(N).normalize();
        Nn[k * 3] = nv.x; Nn[k * 3 + 1] = nv.y; Nn[k * 3 + 2] = nv.z;
      });
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.BufferAttribute(P, 3));
      sg.setAttribute('uv', new THREE.BufferAttribute(U, 2));
      sg.setAttribute('normal', new THREE.BufferAttribute(Nn, 3));
      const grp = new THREE.Group();
      const outer = new THREE.Mesh(sg, outerMat);
      const inner = new THREE.Mesh(sg, CLAY);
      outer.castShadow = true; inner.castShadow = true;
      grp.add(outer, inner);
      grp.position.copy(centre);
      this.scene.add(grp);
      const desc = RAPIER.ColliderDesc.convexHull(P) ?? RAPIER.ColliderDesc.ball(size * 0.08);
      desc.setDensity(1.4).setRestitution(0.35).setFriction(0.6);
      const rb = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(centre.x, centre.y, centre.z).setCcdEnabled(true).setAngularDamping(0.3));
      this.physics.world.createCollider(desc, rb);
      const out = centre.clone().sub(hit).normalize();
      const v = swing.clone().multiplyScalar(rand(3.5, 8)).addScaledVector(out, rand(2, 5)).add(new THREE.Vector3(0, rand(1.5, 4.5), rand(-1, 2)));
      rb.setLinvel(v, true);
      rb.setAngvel({ x: rand(-9, 9), y: rand(-9, 9), z: rand(-9, 9) }, true);
      this.pieces.push({ obj: grp, rb, life: rand(5.5, 7.5), max: 7.5, lastV: v.clone(), baseScale: new THREE.Vector3(1, 1, 1) });
    }

    // a living creature's googly eyes and sneakers pop off
    if (withParts) {
      for (const e of c.eyeGroups()) this.loose(e.group, e.radius, hit, swing, e.pupil);
      for (const shoe of c.shoes()) this.loose(shoe.obj, shoe.radius, hit, swing);
    }
    return groups.filter((g) => g.length >= 3).length;
  }

  private loose(obj: THREE.Object3D, radius: number, hit: THREE.Vector3, swing: THREE.Vector3, pupil?: THREE.Object3D) {
    const p = new THREE.Vector3(); obj.getWorldPosition(p);
    const q = new THREE.Quaternion(); obj.getWorldQuaternion(q);
    const s = new THREE.Vector3(); obj.getWorldScale(s);
    this.scene.attach(obj);
    obj.visible = true;
    const rb = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setRotation(q).setCcdEnabled(true));
    this.physics.world.createCollider(RAPIER.ColliderDesc.ball(Math.max(0.03, radius * s.x)).setRestitution(0.65).setDensity(0.6), rb);
    const out = p.clone().sub(hit).normalize();
    rb.setLinvel(swing.clone().multiplyScalar(rand(2, 5)).addScaledVector(out, rand(2, 4)).add(new THREE.Vector3(0, rand(3, 6), rand(0, 2))), true);
    rb.setAngvel({ x: rand(-6, 6), y: rand(-6, 6), z: rand(-6, 6) }, true);
    this.pieces.push({
      obj, rb, life: rand(7, 9), max: 9, lastV: new THREE.Vector3(), baseScale: obj.scale.clone(),
      pupil: pupil ? { mesh: pupil, p: new THREE.Vector2(), v: new THREE.Vector2(rand(-4, 4), rand(-4, 4)), R: radius } : undefined,
    });
  }

  update(dt: number) {
    for (const pc of this.pieces) {
      pc.life -= dt;
      const t = pc.rb.translation(), r = pc.rb.rotation();
      pc.obj.position.set(t.x, t.y, t.z);
      pc.obj.quaternion.set(r.x, r.y, r.z, r.w);
      const v = pc.rb.linvel();
      const nv = new THREE.Vector3(v.x, v.y, v.z);
      const dv = nv.distanceTo(pc.lastV);
      if (dv > 2.2) this.onClink(dv);
      pc.lastV.copy(nv);
      if (pc.pupil) {
        // the loose disc keeps rattling inside its dome
        const u = pc.pupil;
        u.v.x += (-u.p.x * 30 + rand(-1, 1) * dv * 40 - u.v.x * 2) * dt;
        u.v.y += (-u.p.y * 30 - 25 + rand(-1, 1) * dv * 40 - u.v.y * 2) * dt;
        u.p.addScaledVector(u.v, dt);
        if (u.p.length() > 1) { u.p.setLength(1); u.v.multiplyScalar(-0.5); }
        u.mesh.position.set(u.p.x * u.R * 0.42, u.p.y * u.R * 0.42, u.mesh.position.z);
      }
      const fade = Math.min(1, pc.life / 0.6);
      if (fade < 1) pc.obj.scale.copy(pc.baseScale).multiplyScalar(Math.max(0.001, fade));
    }
    const dead = this.pieces.filter((p) => p.life <= 0);
    for (const d of dead) { this.physics.world.removeRigidBody(d.rb); d.obj.removeFromParent(); }
    if (dead.length) this.pieces = this.pieces.filter((p) => p.life > 0);
  }

  clear() { for (const p of this.pieces) p.life = 0; this.update(0); }
}
