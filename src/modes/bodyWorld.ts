/**
 * "You are the level": tiny creatures walk across the screen; your body silhouette
 * (from the person-segmentation mask) is solid ground. Bridge the lava gap with your arm.
 * Pure grid simulation in cell units (x right, y down), no rendering here.
 */
export type CritterState = 'walk' | 'fall' | 'saved' | 'dead';
export interface Critter {
  id: number; x: number; y: number; vy: number; dir: 1 | -1;
  state: CritterState; t: number; skin: number; stepPhase: number;
}
export interface WorldEvent { type: 'spawn' | 'saved' | 'dead' | 'land'; x: number; y: number; id: number }

export const SOLID = 1, LAVA = 2;

export class BodyWorld {
  readonly terrain: Uint8Array;
  readonly body: Uint8Array;
  critters: Critter[] = [];
  events: WorldEvent[] = [];
  saved = 0; lost = 0; spawned = 0;
  total = 10;
  spawnEvery = 1.7;
  private spawnT = 0.5;
  private nextId = 1;
  door = { x: 3, y: 0 };
  exit = { x0: 0, x1: 0, y0: 0, y1: 0 };
  groundY = 0;
  gap = { a: 0, b: 0 };
  round = 1;
  speed = 7;
  gravity = 70;
  skins = 1;

  constructor(readonly W = 128, readonly H = 72) {
    this.terrain = new Uint8Array(W * H);
    this.body = new Uint8Array(W * H);
    this.buildLevel(1);
  }

  buildLevel(round: number, rnd: () => number = Math.random) {
    const { W, H } = this;
    this.round = round;
    this.terrain.fill(0);
    this.critters = []; this.events = [];
    this.saved = 0; this.lost = 0; this.spawned = 0; this.spawnT = 0.6;
    this.groundY = H - 9;
    const gapW = Math.round(Math.min(W * 0.42, W * (0.2 + 0.05 * (round - 1)) + rnd() * W * 0.06));
    const center = Math.round(W * (0.46 + rnd() * 0.1));
    this.gap = { a: center - (gapW >> 1), b: center + (gapW >> 1) };
    const rightRaise = round >= 3 ? Math.round(H * 0.12) : 0;
    for (let x = 0; x < W; x++) {
      const inGap = x >= this.gap.a && x < this.gap.b;
      const top = x >= this.gap.b ? this.groundY - rightRaise : this.groundY;
      for (let y = 0; y < H; y++) {
        if (inGap) { if (y >= H - 3) this.terrain[y * W + x] = LAVA; }
        else if (y >= top) this.terrain[y * W + x] = SOLID;
      }
    }
    this.door = { x: 3, y: this.groundY };
    const ey = this.groundY - rightRaise;
    this.exit = { x0: W - 9, x1: W - 1, y0: ey - 9, y1: ey + 0.5 };
  }

  clearBody() { this.body.fill(0); }

  /** Fill the body layer from a predicate over cell centres. */
  setBody(isBody: (cx: number, cy: number) => boolean) {
    const { W, H } = this;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) this.body[y * W + x] = isBody(x + 0.5, y + 0.5) ? 1 : 0;
  }

  solid(x: number, y: number): boolean {
    if (x < 0 || x >= this.W) return true;
    if (y < 0) return false;
    if (y >= this.H) return false;
    const i = y * this.W + x;
    return this.terrain[i] === SOLID || this.body[i] === 1;
  }
  lava(x: number, y: number): boolean {
    if (y >= this.H) return true;
    if (x < 0 || x >= this.W || y < 0) return false;
    return this.terrain[y * this.W + x] === LAVA;
  }

  private supported(c: Critter): boolean {
    const row = Math.floor(c.y + 0.05);
    const xi = Math.floor(c.x);
    return this.solid(xi - 1, row) || this.solid(xi, row) || this.solid(xi + 1, row);
  }

  spawn() {
    const c: Critter = {
      id: this.nextId++, x: this.door.x + 1, y: this.door.y - 0.01, vy: 0, dir: 1,
      state: 'walk', t: 0, skin: this.spawned % Math.max(1, this.skins), stepPhase: Math.random() * 6,
    };
    this.critters.push(c); this.spawned++;
    this.events.push({ type: 'spawn', x: c.x, y: c.y, id: c.id });
  }

  get finished() { return this.spawned >= this.total && this.critters.every((c) => c.state === 'saved' || c.state === 'dead'); }

  step(dt: number, wind = 0) {
    const sub = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / sub;
    for (let s = 0; s < sub; s++) this.substep(h, wind);
  }

  private substep(dt: number, wind: number) {
    this.spawnT -= dt;
    if (this.spawnT <= 0 && this.spawned < this.total) { this.spawn(); this.spawnT = this.spawnEvery; }
    for (const c of this.critters) {
      if (c.state === 'saved' || c.state === 'dead') { c.t += dt; continue; }
      c.t += dt;
      // pushed up by a body moving into it (ride on your arm)
      let lift = 0;
      while (lift < this.H && (this.solid(Math.floor(c.x), Math.floor(c.y) - 1) || this.solid(Math.floor(c.x), Math.floor(c.y) - 2))) { c.y -= 1; lift++; }
      if (lift > 0) c.vy = Math.min(c.vy, 0);

      const grounded = c.vy >= 0 && this.supported(c);
      if (grounded) {
        if (c.state === 'fall') { c.state = 'walk'; this.events.push({ type: 'land', x: c.x, y: c.y, id: c.id }); }
        c.y = Math.floor(c.y + 0.05) - 0.001;
        c.vy = 0;
        const nx = c.x + c.dir * this.speed * dt + wind * 10 * dt;
        const front = Math.floor(nx + c.dir * 1.2);
        let climb = 0;
        while (climb <= 3 && this.solid(front, Math.floor(c.y) - climb)) climb++;
        if (climb > 3) c.dir = (c.dir === 1 ? -1 : 1);
        else { c.x = nx; c.y -= climb; }
        // distance walked: the walk cycle is driven by it, so planted feet never slide
        c.stepPhase += climb > 3 ? 0 : Math.abs(c.dir * this.speed * dt + wind * 10 * dt);
      } else {
        c.state = 'fall';
        c.vy = Math.min(45, c.vy + this.gravity * dt);
        const ny = c.y + c.vy * dt;
        // land on anything crossed during this step
        const r0 = Math.floor(c.y + 0.05), r1 = Math.floor(ny + 0.05);
        let landed = false;
        for (let r = r0; r <= r1; r++) {
          const xi = Math.floor(c.x);
          if (this.solid(xi - 1, r) || this.solid(xi, r) || this.solid(xi + 1, r)) { c.y = r - 0.001; c.vy = 0; landed = true; break; }
        }
        if (!landed) c.y = ny;
        c.x += (c.dir * this.speed * 0.35 + wind * 14) * dt;
        c.x = Math.max(1, Math.min(this.W - 2, c.x));
      }
      if (this.lava(Math.floor(c.x), Math.floor(c.y + 0.5)) || c.y > this.H) {
        c.state = 'dead'; c.t = 0; this.lost++;
        this.events.push({ type: 'dead', x: c.x, y: Math.min(c.y, this.H - 1), id: c.id });
        continue;
      }
      const e = this.exit;
      if (c.x >= e.x0 && c.x <= e.x1 && c.y >= e.y0 && c.y <= e.y1 + 0.6) {
        c.state = 'saved'; c.t = 0; this.saved++;
        this.events.push({ type: 'saved', x: c.x, y: c.y, id: c.id });
      }
    }
  }
}
