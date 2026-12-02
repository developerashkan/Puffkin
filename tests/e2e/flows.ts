/**
 * In-browser end-to-end checks, driven through the simulated hands (no camera needed).
 * Run in the dev server page (http://localhost:5180/?demo):
 *   const m = await import('/tests/e2e/flows.ts'); await m.runAll()
 * Each check uses the real app: real MediaPipe cutout model, real Rapier physics,
 * the same gesture classifier as live hands.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Pose = 'pinch' | 'point' | 'open' | 'fist' | 'none';
const P = () => (window as any).puffkin;
const app = () => P().app;
const S = () => P().state();
/** Yield to the event loop without timers: a hidden tab throttles chained timers to once a minute. */
export const yieldNow = () => new Promise<void>((r) => { const ch = new MessageChannel(); ch.port1.onmessage = () => r(); ch.port2.postMessage(0); });
export const sleep = (ms: number) => (ms <= 0 ? yieldNow() : new Promise((r) => setTimeout(r, ms)));

/**
 * Advance the app in game time (deterministic, independent of tab throttling) until `fn` holds.
 * timeoutMs / step are in *game* milliseconds. Async work (the cutout model) gets real time to finish.
 */
async function until(fn: () => boolean, timeoutMs = 15000, step = 100) {
  let t = 0;
  while (t < timeoutMs) {
    if (fn()) return true;
    if (S().phase === 'cutting') { await sleep(100); continue; }
    app().advance(step / 1000);
    t += step;
    await sleep(0);
  }
  return fn();
}
/** Hold the current hand pose for `ms` of game time. */
const hold = async (ms: number) => { app().advance(ms / 1000); await sleep(0); };
const hand = (i: number, x: number, y: number, pose: Pose, size = 80) => app().sim.set(i, { x, y, pose, size, angle: 0, cursor: true });
const noHands = () => { app().sim.set(0, null); app().sim.set(1, null); };
const creature = (id: number) => S().creatures.find((c: any) => c.id === id);
const last = () => S().creatures[S().creatures.length - 1];

export async function ready() {
  for (let i = 0; i < 300; i++) { if (P() && app().running) return true; await sleep(100); }
  return false;
}

/** Point at an object in the demo room (by name, or raw camera px), hold still, blow it to life. */
export async function objectToLife(kindOrX: string | number, rawY = 0) {
  app().setMode('object');
  const before = S().creatures.length;
  let rawX = kindOrX as number;
  if (typeof kindOrX === 'string') {
    const toy = app().source.toys.find((t: any) => t.kind === kindOrX);
    rawX = toy.x; rawY = toy.y;
  }
  const d = app().vp.toDisplay(rawX / 1280, rawY / 720);
  hand(0, d.x, d.y + 36, 'point');
  const cut = await until(() => S().phase === 'sticker', 20000);
  noHands();
  if (!cut) return { ok: false, why: 'no sticker', phase: S().phase };
  const c = last();
  app().simBlow = 1;
  const born = await until(() => creature(c.id)?.state !== 'sticker', 30000);
  app().simBlow = 0;
  const alive = await until(() => creature(c.id)?.state === 'alive', 20000);
  return { ok: born && alive && S().creatures.length === before + 1, id: c.id, verts: c.verts, tris: c.tris };
}

export async function grabAndThrow(id: number) {
  await until(() => creature(id).state === 'alive', 10000);
  let c = creature(id);
  hand(0, c.screen.x, c.screen.y, 'open'); await hold(350);
  c = creature(id); // it may have wandered
  hand(0, c.screen.x, c.screen.y, 'open'); await hold(60);
  hand(0, c.screen.x, c.screen.y, 'pinch');
  const grabbed = await until(() => creature(id).state === 'grabbed', 4000);
  const y0 = creature(id).pos[1];
  for (let k = 1; k <= 8; k++) { hand(0, c.screen.x, c.screen.y - k * 25, 'pinch'); await hold(90); }
  const lifted = creature(id).pos[1] - y0;
  for (let k = 1; k <= 5; k++) { hand(0, c.screen.x + k * 70, c.screen.y - 200 - k * 10, 'pinch'); await hold(50); }
  hand(0, c.screen.x + 420, c.screen.y - 260, 'open');
  const flew = await until(() => creature(id).state === 'flying', 2000, 30);
  noHands();
  const landed = await until(() => creature(id).state === 'alive', 25000);
  return { ok: grabbed && lifted > 0.5 && flew && landed, grabbed, lifted: +lifted.toFixed(2), flew, landed };
}

export async function twoHandStretch(id: number) {
  await until(() => creature(id).state === 'alive', 10000);
  let c = creature(id);
  const s0 = c.scale;
  hand(0, c.screen.x - 30, c.screen.y, 'open'); hand(1, c.screen.x + 30, c.screen.y, 'open'); await hold(350);
  c = creature(id); // it may have wandered meanwhile
  hand(0, c.screen.x - 30, c.screen.y, 'open'); hand(1, c.screen.x + 30, c.screen.y, 'open'); await hold(100);
  hand(0, c.screen.x - 30, c.screen.y, 'pinch'); hand(1, c.screen.x + 30, c.screen.y, 'pinch');
  await until(() => S().holding.length === 2, 3000);
  for (let k = 1; k <= 10; k++) { hand(0, c.screen.x - 30 - k * 4, c.screen.y, 'pinch'); hand(1, c.screen.x + 30 + k * 4, c.screen.y - k * 2, 'pinch'); await hold(80); }
  await hold(300);
  const s1 = creature(id).scale;
  hand(0, c.screen.x - 70, c.screen.y, 'open'); hand(1, c.screen.x + 70, c.screen.y, 'open'); await hold(200);
  noHands();
  await until(() => creature(id).state === 'alive', 20000);
  return { ok: s1 > s0 * 1.6 && !!creature(id), s0, s1 };
}

/** Over-stretching pops the creature — and the real object reappears where it stood. */
export async function overStretchPops(id: number) {
  await until(() => creature(id).state === 'alive', 10000);
  const c = creature(id);
  const patches0 = (app() as any).holes.size;
  hand(0, c.screen.x - 20, c.screen.y, 'open'); hand(1, c.screen.x + 20, c.screen.y, 'open'); await hold(350);
  hand(0, c.screen.x - 20, c.screen.y, 'pinch'); hand(1, c.screen.x + 20, c.screen.y, 'pinch'); await hold(300);
  for (let k = 1; k <= 14; k++) { hand(0, c.screen.x - 20 - k * 25, c.screen.y, 'pinch'); hand(1, c.screen.x + 20 + k * 25, c.screen.y, 'pinch'); await hold(60); }
  const gone = await until(() => !creature(id), 3000);
  noHands(); await hold(300);
  return { ok: gone && (app() as any).holes.size === patches0 - 1, gone, holesBefore: patches0, holesAfter: (app() as any).holes.size };
}

export async function poke(id: number) {
  const c = creature(id);
  const x0 = c.pos[0];
  hand(0, c.screen.x + 200, c.screen.y, 'point'); await hold(300);
  hand(0, c.screen.x, c.screen.y - c.screen.r * 0.2, 'point');
  const reacted = await until(() => Math.abs(creature(id).pos[0] - x0) > 0.05 || creature(id).pos[1] > c.pos[1] + 0.1, 3000, 50);
  noHands();
  return { ok: reacted };
}

export async function callWithPalm(id: number) {
  await until(() => creature(id).state === 'alive', 10000);
  const c = creature(id);
  const targetX = c.screen.x < innerWidth / 2 ? innerWidth * 0.8 : innerWidth * 0.2;
  const d0 = Math.abs(c.screen.x - targetX);
  hand(0, targetX, innerHeight * 0.45, 'open');
  await hold(6000);
  const d1 = Math.abs(creature(id).screen.x - targetX);
  noHands();
  return { ok: d1 < d0 * 0.6, d0: Math.round(d0), d1: Math.round(d1) };
}

export async function windBlow(id: number) {
  await until(() => creature(id).state === 'alive', 10000);
  const z0 = creature(id).pos[2];
  app().simBlow = 1; await hold(1500); app().simBlow = 0;
  const z1 = creature(id).pos[2];
  return { ok: z1 < z0 - 0.3, z0, z1 };
}

/** Draw a closed loop in the air with a pointing finger. */
export async function drawToLife() {
  app().setMode('draw');
  const before = S().creatures.length;
  const cx = innerWidth * 0.5, cy = innerHeight * 0.42, r = Math.min(innerWidth, innerHeight) * 0.16;
  hand(0, cx + r, cy, 'point'); await hold(400);
  const N = 40;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    const rr = r * (1 + 0.25 * Math.sin(a * 3)); // wobbly blob with bumps
    hand(0, cx + Math.cos(a) * rr, cy + Math.sin(a) * rr * 0.85, 'point');
    await hold(45);
  }
  hand(0, cx + r * 2, cy, 'open');
  const sticker = await until(() => S().phase === 'sticker', 6000);
  noHands();
  if (!sticker) return { ok: false, why: 'no sticker', phase: S().phase };
  app().simBlow = 1;
  const id = last().id;
  const born = await until(() => creature(id)?.state !== 'sticker', 30000);
  app().simBlow = 0;
  app().setMode('object');
  return { ok: born && S().creatures.length === before + 1, id, src: creature(id).source };
}

/** Body mode: no bridge → lost; an injected "arm" across the gap → saved. */
export async function bodyBridge() {
  app().setMode('body');
  await hold(300);
  const b = app().body;
  b.world.buildLevel(1, () => 0.5); b.world.total = 3; b.world.spawnEvery = 1.2;
  const cell = b.cell, g = b.world.groundY, gap = b.world.gap;
  b.simBody = (x: number, y: number) => x > (gap.a - 4) * cell && x < (gap.b + 4) * cell && y > g * cell && y < (g + 3) * cell;
  const done = await until(() => b.world.finished || b.world.saved >= 3, 60000, 200);
  const saved = b.world.saved, lost = b.world.lost;
  b.simBody = null;
  app().setMode('object');
  return { ok: done && saved === 3 && lost === 0, saved, lost };
}

/** Fist → point ignites the blade below a target, a beat to settle, then a fast sideways swipe through it. */
async function swipeThrough(x: number, y: number) {
  const fx = x - 220, fy = y + 110;
  hand(0, fx, fy, 'fist'); await hold(400);
  hand(0, fx, fy, 'point'); await hold(700);
  const armed = app().blades.isArmed(0);
  for (let i = 0; i <= 10; i++) { hand(0, fx + i * 50, fy, 'point'); app().advance(1 / 60); }
  return armed;
}

/** A deliberate blade cut halves the creature: a panicking runner (legs) and a flopper (eyes). */
export async function bladeHalvesCreature(id: number) {
  await until(() => creature(id).state === 'alive', 10000);
  const c = creature(id);
  const n0 = S().creatures.length;
  const armed = await swipeThrough(c.screen.x, c.screen.y);
  const gone = !creature(id);
  const pieces = S().creatures.filter((x: any) => x.piece);
  await hold(150);
  const slow = app().timeScale;
  hand(0, 200, 600, 'open'); await hold(400); noHands();
  await hold(1500);
  const roles = S().creatures.filter((x: any) => x.piece).map((x: any) => x.piece).sort();
  await hold(8000); // pieces live a few seconds, then poof
  const left = S().creatures.filter((x: any) => x.piece).length;
  return { ok: armed && gone && pieces.length === 2 && S().creatures.length <= n0 + 1 && slow < 0.4 && left === 0, armed, gone, pieces: pieces.length, roles, slowDuring: +slow.toFixed(2), piecesAfter8s: left };
}

/** Igniting the blade right on top of a creature must not cut it (only deliberate swings do). */
export async function bladeNoAccidentalCut(id: number) {
  await until(() => creature(id).state === 'alive', 10000);
  const c = creature(id);
  hand(0, c.screen.x, c.screen.y + 40, 'fist'); await hold(400);
  hand(0, c.screen.x, c.screen.y + 40, 'point'); await hold(300);
  // slow drag through it
  for (let i = 0; i < 20; i++) { hand(0, c.screen.x + i * 4, c.screen.y + 40, 'point'); app().advance(1 / 60); }
  const survived = !!creature(id);
  hand(0, 200, 600, 'open'); await hold(400); noHands();
  return { ok: survived, survived };
}

/** A hard punch with a fist smashes a creature into shards. */
export async function punchSmashes(id: number) {
  await until(() => creature(id).state === 'alive', 10000);
  let c = creature(id);
  const shards0 = app().shatter.pieces.length;
  hand(0, c.screen.x - 320, c.screen.y, 'fist'); await hold(300);
  c = creature(id); // it may have moved
  for (let i = 0; i <= 8; i++) { hand(0, c.screen.x - 320 + i * 80, c.screen.y, 'fist'); app().advance(1 / 60); }
  const shards = app().shatter.pieces.length - shards0;
  noHands(); await hold(2500);
  return { ok: !creature(id) && shards >= 8, shards };
}
/**
 * Left alone, the creatures build: bricks appear, get carried and stacked (tower/wall).
 * Uses a recording stand-in for Ollama so conversations can be checked too.
 */
export async function societyLeftAlone() {
  const a = app();
  const prompts: string[] = [];
  const realLlm = { status: a.llm.status, model: a.llm.model, json: a.llm.json };
  a.llm.status = 'ok'; a.llm.model = 'test';
  a.llm.json = async (msgs: { role: string; content: string }[], schema: any) => {
    prompts.push(msgs[0].content);
    const p = schema.properties, n = prompts.length;
    return p.name ? { name: `N${n}`, character: 'someone', wish: 'a thing', talks: 'plainly', voice: p.voice.enum[n % 8], loves: [] }
      : p.do ? { do: ['build', 'explore', 'talk_to_friend', 'play'][n % 4], to: p.to.enum[1] ?? '', say: `Line ${n} here` } : { say: `Line ${n} here`, done: n % 3 === 0 };
  };
  try {
    // a society needs at least two members
    while (a.creatures.filter((x: any) => x.alive && x.rb && !x.piece).length < 2) {
      const r = await objectToLife(a.creatures.length % 2 ? 'mug' : 'duck');
      if (!r.ok) break;
    }
    noHands();
    const t0 = a.time;
    const thoughts = new Set<string>();
    let maxH = 0, bubbles = 0;
    for (let i = 0; i < 90; i++) {
      await hold(500);
      for (const c of a.creatures) { const th = a.society.thought(c); if (th) thoughts.add(th); }
      maxH = Math.max(maxH, a.society.towerHeight());
      bubbles = Math.max(bubbles, a.society.bubbles.length);
    }
    const placed = a.society.bricks.filter((b: any) => b.placed).length;
    return {
      ok: a.society.bricks.length > 0 && placed >= 2 && thoughts.size >= 3 && prompts.length > 0,
      gameSeconds: Math.round(a.time - t0), bricks: a.society.bricks.length, placed, towerHeight: maxH, pattern: a.society.pattern,
      thoughts: [...thoughts], llmCalls: prompts.length, maxBubbles: bubbles, samplePrompt: prompts[0]?.slice(0, 400),
    };
  } finally {
    a.llm.status = realLlm.status; a.llm.model = realLlm.model; a.llm.json = realLlm.json;
  }
}

/** Local speech-to-text: a recorded sentence goes through Whisper in the browser. */
export async function speechToText() {
  const a = app();
  for (let i = 0; i < 200 && (a.listener.status === 'loading' || a.listener.status === 'off'); i++) await sleep(300);
  if (a.listener.status !== 'ready') return { ok: false, status: a.listener.status, error: a.listener.error };
  const buf = await (await fetch('/tests/fixtures/hello-mug.wav')).arrayBuffer();
  const ctx = new OfflineAudioContext(1, 16000 * 5, 16000);
  const audio = await ctx.decodeAudioData(buf);
  const pcm = new Float32Array(audio.getChannelData(0));
  const r = await a.listener.call({ type: 'transcribe', audio: pcm, language: 'english' }, [pcm.buffer]);
  const text = String(r.text ?? '');
  return { ok: /little mug/i.test(text) && /building/i.test(text), text };
}

export async function runAll() {
  const report: Record<string, unknown> = {};
  report.ready = await ready();
  const mug = await objectToLife('mug'); report.mugToLife = mug;
  if (mug.ok) {
    report.grabThrow = await grabAndThrow(mug.id!);
    report.stretch = await twoHandStretch(mug.id!);
    report.poke = await poke(mug.id!);
    report.call = await callWithPalm(mug.id!);
    report.wind = await windBlow(mug.id!);
    report.pop = await overStretchPops(mug.id!);
  }
  report.duckToLife = await objectToLife('duck');
  if ((report.duckToLife as any).ok) {
    const id = (report.duckToLife as any).id;
    report.bladeNoAccident = await bladeNoAccidentalCut(id);
    report.bladeHalves = await bladeHalvesCreature(id);
  }
  const apple = await objectToLife('apple');
  report.appleToLife = apple;
  if ((apple as any).ok) report.punch = await punchSmashes((apple as any).id);
  report.draw = await drawToLife();
  report.society = await societyLeftAlone();
  report.speech = await speechToText();
  report.body = await bodyBridge();
  report.lastError = S().lastError;
  report.fps = S().fps;
  return report;
}
