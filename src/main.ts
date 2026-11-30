import './style.css';
import { App } from './app';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const app = new App({
  app: $('app'),
  bg: $('bg'),
  gl: $<HTMLCanvasElement>('gl'),
  ov: $<HTMLCanvasElement>('ov'),
  ui: $('ui'),
});

// Test / debugging handle (also handy from the browser console).
const w = window as unknown as Record<string, unknown>;
w.puffkin = {
  app,
  state: () => ({
    running: app.running,
    mode: app.mode,
    phase: app.puff.phase,
    sub: app.puff.sub,
    fps: Math.round(app.fps),
    blow: +app.blow.toFixed(2),
    lastError: app.lastError,
    hands: app.hands.hands.map((h) => ({ slot: h.slot, pose: h.stablePose, pinching: h.pinching, x: Math.round(h.palm.x), y: Math.round(h.palm.y) })),
    holding: [...app.interaction.holding].map(([s, c]) => [s, c.id]),
    creatures: app.creatures.map((c) => ({
      id: c.id, name: c.name, state: c.state, source: c.spec.source, piece: c.piece, emote: c.emote.kind, inflate: +c.inflate.toFixed(2), scale: +c.userScale.toFixed(2),
      pos: c.root.position.toArray().map((v) => +v.toFixed(2)), screen: (() => { const s = c.screenCircle(app.stage); return { x: Math.round(s.x), y: Math.round(s.y), r: Math.round(s.r) }; })(),
      verts: c.shape.positions.length / 3, tris: c.shape.indices.length / 3,
    })),
    body: app.mode === 'body' ? { saved: app.body.world.saved, lost: app.body.world.lost, spawned: app.body.world.spawned, round: app.body.world.round, gap: app.body.world.gap, groundY: app.body.world.groundY, cell: app.body.cell } : null,
  }),
};

const params = new URLSearchParams(location.search);
if (params.has('demo')) void app.start('demo');
