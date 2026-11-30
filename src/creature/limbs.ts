import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
// tapered hose segment (radius 1 at the root, 0.82 at the far end) and smooth ball joints
const SEG = new THREE.CylinderGeometry(0.82, 1, 1, 16, 1, true);
const BALL = new THREE.SphereGeometry(1, 20, 14);

export const LIMB_MAT = new THREE.MeshPhysicalMaterial({ color: 0x1c1c1e, roughness: 0.55, sheen: 0.4, sheenRoughness: 0.5, sheenColor: new THREE.Color(0x555555) });
const LEATHER = new THREE.MeshPhysicalMaterial({ color: 0xfaf7f0, roughness: 0.48, clearcoat: 0.25, clearcoatRoughness: 0.5 });
const RUBBER = new THREE.MeshStandardMaterial({ color: 0x2b2b2b, roughness: 0.85 });
const ACCENT = new THREE.MeshStandardMaterial({ color: 0xff4d8b, roughness: 0.6 });
const GLOVE = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.62, sheen: 0.6, sheenRoughness: 0.8, sheenColor: new THREE.Color(0xffffff) });

/** Sneaker: leather upper, rubber sole, coloured stripe. Built around the ankle at the origin. */
function makeShoe(r: number): THREE.Group {
  const g = new THREE.Group();
  const upper = new THREE.Mesh(BALL, LEATHER);
  upper.scale.set(r * 2.1, r * 1.45, r * 3.1); upper.position.set(0, -r * 0.4, r * 1.1);
  const toe = new THREE.Mesh(BALL, LEATHER);
  toe.scale.set(r * 1.9, r * 1.25, r * 1.7); toe.position.set(0, -r * 0.75, r * 3.0);
  const sole = new THREE.Mesh(BALL, RUBBER);
  sole.scale.set(r * 2.3, r * 0.55, r * 3.9); sole.position.set(0, -r * 1.55, r * 1.6);
  const stripe = new THREE.Mesh(BALL, ACCENT);
  stripe.scale.set(r * 2.15, r * 0.35, r * 2.2); stripe.position.set(0, -r * 0.55, r * 1.3);
  for (const m of [upper, toe, sole, stripe]) { m.castShadow = true; g.add(m); }
  return g;
}

/** Cartoon glove: puffy palm, thumb and a cuff. */
function makeGlove(r: number): THREE.Group {
  const g = new THREE.Group();
  const palm = new THREE.Mesh(BALL, GLOVE); palm.scale.set(r * 2.1, r * 2.3, r * 1.6);
  const thumb = new THREE.Mesh(BALL, GLOVE); thumb.scale.setScalar(r * 0.95); thumb.position.set(r * 1.7, r * 0.4, r * 0.5);
  const cuff = new THREE.Mesh(new THREE.TorusGeometry(r * 1.35, r * 0.45, 10, 20), GLOVE); cuff.rotation.x = Math.PI / 2; cuff.position.y = r * 2.0;
  for (const m of [palm, thumb, cuff]) { m.castShadow = true; g.add(m); }
  return g;
}

/** Rubber-hose limb (two tapered bones + ball joints + shoe/glove) solved with analytic two-bone IK. */
export class Limb {
  readonly group = new THREE.Group();
  private upper: THREE.Mesh; private lower: THREE.Mesh; private joint: THREE.Mesh; private rootBall: THREE.Mesh;
  readonly end: THREE.Group;
  private mid = new THREE.Vector3();
  private dir = new THREE.Vector3();
  private perp = new THREE.Vector3();
  private unit = new THREE.Vector3();
  private endP = new THREE.Vector3();
  private q = new THREE.Quaternion();

  constructor(readonly kind: 'leg' | 'arm', public radius: number) {
    this.upper = new THREE.Mesh(SEG, LIMB_MAT); this.lower = new THREE.Mesh(SEG, LIMB_MAT);
    this.joint = new THREE.Mesh(BALL, LIMB_MAT); this.rootBall = new THREE.Mesh(BALL, LIMB_MAT);
    for (const m of [this.upper, this.lower, this.joint, this.rootBall]) { m.castShadow = true; this.group.add(m); }
    this.end = kind === 'leg' ? makeShoe(1) : makeGlove(1);
    this.group.add(this.end);
  }

  private bone(m: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, r: number) {
    this.dir.subVectors(b, a);
    const len = this.dir.length();
    m.position.addVectors(a, b).multiplyScalar(0.5);
    // cylinder +Y points from b (bottom, radius 1) to... flip so the thick end is at `a`
    if (len > 1e-5) m.quaternion.setFromUnitVectors(UP, this.dir.divideScalar(-len));
    m.scale.set(r, Math.max(1e-3, len), r);
  }

  /** Root and end in world space; `bend` = preferred knee/elbow direction; `facing` orients the shoe/glove. */
  solve(root: THREE.Vector3, end: THREE.Vector3, length: number, bend: THREE.Vector3, scale = 1, facing?: THREE.Quaternion) {
    const a = length * 0.5, b = length * 0.5;
    this.dir.subVectors(end, root);
    let d = this.dir.length();
    const maxD = (a + b) * 0.999;
    if (d > maxD) { this.dir.multiplyScalar(maxD / d); d = maxD; }
    this.endP.copy(root).add(this.dir);
    this.unit.copy(this.dir).divideScalar(Math.max(1e-6, d));
    const along = (a * a - b * b + d * d) / (2 * Math.max(1e-6, d));
    const h = Math.sqrt(Math.max(0, a * a - along * along));
    this.perp.copy(bend).addScaledVector(this.unit, -bend.dot(this.unit));
    if (this.perp.lengthSq() < 1e-8) this.perp.set(0, 0, 1);
    this.perp.normalize();
    this.mid.copy(root).addScaledVector(this.unit, along).addScaledVector(this.perp, h);
    const r = this.radius * scale;
    this.bone(this.upper, root, this.mid, r);
    this.bone(this.lower, this.mid, this.endP, r * 0.86);
    this.joint.position.copy(this.mid); this.joint.scale.setScalar(r * 0.95);
    this.rootBall.position.copy(root); this.rootBall.scale.setScalar(r * 1.05);
    this.end.position.copy(this.endP);
    this.end.scale.setScalar(r);
    if (facing) this.end.quaternion.copy(facing);
    else {
      // gloves point along the forearm
      this.q.setFromUnitVectors(UP, this.dir.subVectors(this.mid, this.endP).normalize());
      this.end.quaternion.copy(this.q);
    }
    return this.endP;
  }
}
