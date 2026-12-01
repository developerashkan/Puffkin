import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Creature } from '../creature/creature';
import { RAPIER, type Physics } from '../world/physics';
import type { Stage } from '../world/stage';
import type { ChatMsg, Ollama } from '../voice/llm';
import type { Voices, VoiceStyle } from '../voice/tts';
import { clamp, rand } from '../util/math';

/**
 * A tiny society. Left alone, the creatures decide for themselves what to do — fetch bricks,
 * build, chat, nap, dance, wander, or make mischief — with a per-creature Q-learning policy
 * (softmax, so never fully predictable) shaped by each one's personality. Rewards come from what
 * actually happens in the physics world (a brick placed, a new height record, the tower falling).
 * Conversations (with each other and with you) are generated live by the local LLM from each
 * creature's persona, memory and recent events — nothing is scripted.
 */
type Act = 'fetch' | 'build' | 'chat' | 'rest' | 'dance' | 'wander' | 'mischief';
const ACTS: Act[] = ['fetch', 'build', 'chat', 'rest', 'dance', 'wander', 'mischief'];
const ALPHA = 0.25, GAMMA = 0.8;

export interface Traits { builder: number; social: number; lazy: number; chaos: number }
export interface Mind {
  name: string; label: string; traits: Traits; voice: VoiceStyle;
  memory: ChatMsg[];
  q: Map<string, number[]>;
  energy: number;
  task: { act: Act; t: number; s: string; target?: Creature } | null;
  carry: Brick | null;
  placed: number;
}
interface Brick { mesh: THREE.Mesh; rb: RAPIER.RigidBody; held: Creature | null; placed: boolean }
export interface Bubble { c: Creature; text: string; t: number; dur: number }

const CLAY = ['#e07a5f', '#f2cc8f', '#81b29a', '#3d405b', '#ff4d8b', '#b8a4ed'];
const BRICK = { w: 0.34, h: 0.16, d: 0.2 };
const brickGeo = new RoundedBoxGeometry(BRICK.w, BRICK.h, BRICK.d, 3, 0.035);

export class Society {
  minds = new Map<Creature, Mind>();
  bricks: Brick[] = [];
  site: { x: number; z: number } | null = null;
  pattern: 'tower' | 'wall' = 'tower';
  alone = 0;
  active = false;
  bubbles: Bubble[] = [];
  events: string[] = [];
  private bestHeight = 0;
  private lastHeight = 0;
  private convo: { a: Creature; b: Creature } | null = null;
  private convoCd = 6;
  lang: 'en' | 'fa' = 'en';
  onSay: (c: Creature, text: string) => void = () => {};
  /** No system voice for this language: speak in creature babble instead (subtitles show the words). */
  onBabble: (c: Creature, seconds: number) => void = () => {};
  private reactCd = new Map<Creature, number>();

  constructor(private stage: Stage, private physics: Physics, private llm: Ollama, private voices: Voices) {}

  // ---------------- minds ----------------

  mind(c: Creature): Mind {
    let m = this.minds.get(c);
    if (!m) {
      const t: Traits = { builder: rand(0, 1), social: rand(0, 1), lazy: rand(0, 1), chaos: rand(0, 0.8) };
      const iv = c.identity.voice;
      m = {
        name: c.name, label: c.identity.noun, traits: t,
        // the kind's voice, a little higher for small creatures, quick and clear (never sing-song)
        voice: { pitch: clamp(iv.pitch + 0.12 / Math.max(0.7, c.bodySize) + rand(-0.04, 0.04), 0.92, 1.32), rate: clamp(iv.rate + t.chaos * 0.06 - t.lazy * 0.05, 1.05, 1.38) },
        memory: [], q: new Map(), energy: rand(0.5, 1), task: null, carry: null, placed: 0,
      };
      this.minds.set(c, m);
    }
    return m;
  }

  event(text: string) { this.events.push(text); if (this.events.length > 6) this.events.shift(); }

  private describe(t: Traits) {
    const w: string[] = [];
    if (t.builder > 0.6) w.push('a proud little builder'); if (t.social > 0.6) w.push('chatty and warm');
    if (t.lazy > 0.6) w.push('sleepy and lazy'); if (t.chaos > 0.55) w.push('a mischievous prankster');
    if (!w.length) w.push('curious and easily surprised');
    return w.join(', ');
  }

  private system(c: Creature, langOverride?: 'en' | 'fa'): ChatMsg {
    const m = this.mind(c);
    const friends = [...this.minds.keys()].filter((x) => x !== c && x.alive && !x.piece).map((x) => `${x.name} (a ${this.mind(x).label})`).join(', ') || 'nobody yet';
    const lang = (langOverride ?? this.lang) === 'fa' ? 'colloquial spoken Persian (Farsi, Tehrani style), simple everyday words' : 'casual spoken English, simple words';
    const mood = c.mood < -0.5 ? 'You are ANGRY at the human right now (they hit you and you crashed). Complain, grumble, be dramatic.'
      : c.mood < -0.2 ? 'You are upset and a bit sulky with the human.'
      : c.mood > 0.4 ? 'You are very happy and grateful toward the human.' : '';
    const h = this.towerHeight();
    const id = c.identity;
    const doing = c.hobby ? `You were just busy with your favourite pastime (${c.hobby}). ` : '';
    // the stable part first: Ollama reuses its cache for a repeated prefix, so replies start sooner
    return {
      role: 'system',
      content: `You are ${m.name}, a real ${id.noun} on a desk that a human just brought to life. You are ${id.persona} ` +
        `Talk like a ${id.noun} would, about ${id.noun} things. Always answer in ${lang}. ` +
        `Reply with ONE short sentence (at most 12 words), like a quick line in a conversation. No emojis, no stage directions, no quotation marks.\n` +
        `Personality: ${this.describe(m.traits)}. ${mood} ${doing}${id.facts?.() ?? ''} Friends here: ${friends}. ` +
        (h > 0 ? `You and your friends are building a ${this.pattern} that is ${h} bricks tall. ` : '') +
        (this.events.length ? `Recent events: ${this.events.join('; ')}.` : ''),
    };
  }

  // ---------------- talking ----------------

  /** The human spoke to a creature. */
  async userSaid(text: string, c: Creature, lang?: 'en' | 'fa'): Promise<boolean> {
    const m = this.mind(c);
    m.memory.push({ role: 'user', content: `The human says: ${text}` });
    // answer in the language the human just spoke
    const l = lang ?? (/[\u0600-\u06FF]/.test(text) ? 'fa' : 'en');
    this.thinking.add(c);
    const t0 = performance.now();
    const reply = await this.llm.chat([this.system(c, l), ...m.memory.slice(-6)], l === 'fa' ? 60 : 40).finally(() => this.thinking.delete(c));
    this.lastReplyMs = performance.now() - t0;
    if (!reply || !c.alive) return !!reply;
    m.memory.push({ role: 'assistant', content: reply });
    await this.say(c, reply);
    return true;
  }

  /** Creatures working out what to say (a "\u2026" thought over them). */
  thinking = new Set<Creature>();
  /** Last LLM round-trip for a reply to the human, ms (harness). */
  lastReplyMs = 0;
  /** Spoken lines (harness): text, when the voice started, and whether a real voice spoke it. */
  spoken: { text: string; voiced: boolean; startMs: number }[] = [];

  private async say(c: Creature, text: string) {
    let dur = Math.max(1.4, text.length * 0.055);
    this.bubbles = this.bubbles.filter((b) => b.c !== c);
    const bubble: Bubble = { c, text, t: 0, dur: dur + 0.8 };
    this.bubbles.push(bubble);
    this.onSay(c, text);
    const voiced = this.voices.canSpeak(text);
    this.spoken.push({ text, voiced, startMs: performance.now() });
    if (this.spoken.length > 20) this.spoken.shift();
    if (voiced) {
      // the mouth moves exactly as long as the voice speaks; the bubble stays a moment longer
      await this.voices.speak(text, this.mind(c).voice, (s) => { dur = s; c.talk(s); bubble.t = 0; bubble.dur = s + 1.2; });
    } else { c.talk(dur); this.onBabble(c, dur); await new Promise((r) => setTimeout(r, dur * 1000)); }
  }

  /** A spontaneous line when something happens to it (hit and crashed, or helped up). */
  async react(c: Creature, what: 'hurt' | 'helped') {
    if (!this.llm.available || (this.reactCd.get(c) ?? 0) > performance.now() || this.bubbles.some((b) => b.c === c)) return;
    this.reactCd.set(c, performance.now() + 7000);
    const m = this.mind(c);
    const ask = what === 'hurt'
      ? 'The human just smacked you and you crashed into something. React out loud, upset and dramatic.'
      : 'The human just gently helped you back onto your feet. React out loud, relieved and thankful.';
    const line = await this.llm.chat([this.system(c), ...m.memory.slice(-4), { role: 'user', content: ask }]);
    if (!line || !c.alive) return;
    m.memory.push({ role: 'assistant', content: line });
    await this.say(c, line);
  }

  /** Two creatures meet and talk; every line is generated from their personas and the moment. */
  private async converse(a: Creature, b: Creature) {
    this.convo = { a, b };
    a.chatWith = b; b.chatWith = a;
    try {
      const ma = this.mind(a), mb = this.mind(b);
      const opener = await this.llm.chat([this.system(a), ...ma.memory.slice(-4),
        { role: 'user', content: `You walk up to ${mb.name}, a ${mb.label}. Start a little chat about anything on your mind right now.` }]);
      if (!opener || !a.alive || !b.alive) return;
      ma.memory.push({ role: 'assistant', content: opener });
      await this.say(a, opener);
      let last = opener, speaker = b, listener = a;
      const turns = 1 + Math.floor(rand(1, 3.5));
      for (let i = 0; i < turns; i++) {
        const ms = this.mind(speaker), ml = this.mind(listener);
        const line = await this.llm.chat([this.system(speaker), ...ms.memory.slice(-4),
          { role: 'user', content: `${ml.name} (a ${ml.label}) says to you: ${last}` }]);
        if (!line || !speaker.alive || !listener.alive) return;
        ms.memory.push({ role: 'user', content: `${ml.name} said: ${last}` }, { role: 'assistant', content: line });
        await this.say(speaker, line);
        last = line; [speaker, listener] = [listener, speaker];
      }
    } finally {
      a.chatWith = null; b.chatWith = null;
      this.convo = null;
      this.convoCd = rand(8, 16);
      this.reward(a, 0.4 + this.mind(a).traits.social * 0.6);
      this.reward(b, 0.4 + this.mind(b).traits.social * 0.6);
    }
  }

  // ---------------- building ----------------

  private spawnPile() {
    const W = this.stage.halfW;
    const px = rand(-W + 1.2, W - 1.2);
    this.site = { x: Math.max(-W + 1, Math.min(W - 1, px + (px > 0 ? -2.2 : 2.2))), z: rand(-0.6, 0.6) };
    this.pattern = Math.random() < 0.6 ? 'tower' : 'wall';
    for (let i = 0; i < 12; i++) {
      const mesh = new THREE.Mesh(brickGeo, new THREE.MeshPhysicalMaterial({ color: CLAY[i % CLAY.length], roughness: 0.7, clearcoat: 0.2 }));
      mesh.castShadow = true; mesh.receiveShadow = true;
      this.stage.scene.add(mesh);
      const y = this.stage.floorY + 2 + i * 0.25;
      const rb = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(px + rand(-0.4, 0.4), y, rand(-0.5, 0.5)).setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rand(0, 3), 0))).setCcdEnabled(true));
      this.physics.world.createCollider(RAPIER.ColliderDesc.cuboid(BRICK.w / 2, BRICK.h / 2, BRICK.d / 2).setDensity(0.6).setFriction(0.9).setRestitution(0.05), rb);
      this.bricks.push({ mesh, rb, held: null, placed: false });
    }
    this.event('a pile of clay bricks appeared');
  }

  towerHeight(): number {
    if (!this.site) return 0;
    let top = this.stage.floorY;
    for (const b of this.bricks) {
      if (!b.placed || b.held) continue;
      const p = b.rb.translation();
      if (Math.abs(p.x - this.siteSlot().x) < 0.6 || this.pattern === 'wall') top = Math.max(top, p.y + BRICK.h / 2);
    }
    return Math.round((top - this.stage.floorY) / BRICK.h);
  }

  private siteSlot() {
    const s = this.site!;
    if (this.pattern === 'tower') return { x: s.x, z: s.z };
    const placed = this.bricks.filter((b) => b.placed).length;
    return { x: s.x + ((placed % 4) - 1.5) * BRICK.w * 1.02, z: s.z };
  }

  private topAt(x: number, z: number, ignore?: RAPIER.RigidBody) {
    const hit = this.physics.world.castRay(new RAPIER.Ray({ x, y: this.stage.floorY + 8, z }, { x: 0, y: -1, z: 0 }), 20, true, undefined, undefined, undefined, ignore);
    return hit ? this.stage.floorY + 8 - hit.timeOfImpact : this.stage.floorY;
  }

  private place(c: Creature, b: Brick) {
    const slot = this.siteSlot();
    const x = slot.x + rand(-0.03, 0.03), z = slot.z + rand(-0.02, 0.02);
    // stacking must not land on the builder itself
    const top = this.topAt(x, z, c.rb);
    b.rb.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    b.rb.setTranslation({ x, y: Math.max(top, this.stage.floorY) + BRICK.h / 2 + 0.03, z }, true);
    b.rb.setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rand(-0.06, 0.06), 0)), true);
    b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true); b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    b.held = null; b.placed = true;
  }

  private drop(m: Mind) {
    if (!m.carry) return;
    m.carry.rb.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    m.carry.held = null; m.carry = null;
  }

  // ---------------- learning ----------------

  private stateOf(c: Creature, m: Mind) {
    const h = Math.min(3, Math.floor(this.towerHeight() / 3));
    const near = [...this.minds.keys()].some((x) => x !== c && x.alive && x.root.position.distanceTo(c.root.position) < 2.5) ? 1 : 0;
    return `${m.carry ? 1 : 0}${h}${near}${m.energy < 0.35 ? 0 : 1}`;
  }

  private choose(c: Creature, m: Mind): Act {
    const s = this.stateOf(c, m);
    const q = m.q.get(s) ?? ACTS.map(() => 0);
    m.q.set(s, q);
    const t = m.traits;
    const bias: Record<Act, number> = {
      fetch: m.carry ? -5 : t.builder * 0.8 + (this.bricks.some((b) => !b.placed && !b.held) ? 0 : -5),
      build: m.carry ? 1.2 + t.builder : -5,
      chat: t.social * 0.9 - (this.convo || !this.llm.available ? 5 : 0),
      rest: t.lazy * 0.8 + (m.energy < 0.3 ? 1 : -0.3),
      dance: 0.2, wander: 0.1,
      mischief: t.chaos * 1.1 - 0.4 + (this.towerHeight() > 3 ? 0.3 : -5),
    };
    // softmax with temperature: mostly sensible, sometimes surprising
    const tau = 0.55;
    const logits = ACTS.map((a, i) => (q[i] + bias[a]) / tau);
    const mx = Math.max(...logits);
    const ws = logits.map((l) => Math.exp(l - mx));
    let r = Math.random() * ws.reduce((x, y) => x + y, 0);
    for (let i = 0; i < ACTS.length; i++) { r -= ws[i]; if (r <= 0) return ACTS[i]; }
    return 'wander';
  }

  private reward(c: Creature, r: number) {
    const m = this.minds.get(c);
    if (!m?.task) return;
    const { s, act } = m.task;
    const q = m.q.get(s) ?? ACTS.map(() => 0);
    const i = ACTS.indexOf(act);
    const s2 = this.stateOf(c, m);
    const q2 = m.q.get(s2) ?? ACTS.map(() => 0);
    q[i] += ALPHA * (r + GAMMA * Math.max(...q2) - q[i]);
    m.q.set(s, q);
  }

  private finish(c: Creature, r: number) {
    this.reward(c, r);
    const m = this.minds.get(c);
    if (m) m.task = null;
    c.goal = null;
  }

  // ---------------- tick ----------------

  update(dt: number, creatures: Creature[], handsPresent: boolean) {
    for (const [c, m] of [...this.minds]) if (!creatures.includes(c) || !c.alive) { this.drop(m); this.minds.delete(c); }
    this.alone = handsPresent ? 0 : this.alone + dt;
    for (const b of this.bubbles) b.t += dt;
    this.bubbles = this.bubbles.filter((b) => b.t < b.dur && b.c.alive);
    const people = creatures.filter((c) => c.alive && !c.piece && c.rb);
    const wasActive = this.active;
    this.active = this.alone > 6 && people.length > 0;
    if (this.active && !wasActive) this.event('the human went away');
    if (!this.active && wasActive) {
      for (const c of people) { const m = this.mind(c); this.drop(m); m.task = null; c.goal = null; c.sayHi(); }
      this.event('the human came back');
    }

    // carried bricks ride above the carrier's head
    for (const b of this.bricks) {
      if (!b.held) continue;
      const c = b.held, top = c.root.position.clone();
      top.y += (c.shape.bounds.maxY + 0.12) * c.userScale + BRICK.h / 2;
      b.rb.setNextKinematicTranslation(top);
    }
    for (const b of this.bricks) {
      const p = b.rb.translation(), q = b.rb.rotation();
      b.mesh.position.set(p.x, p.y, p.z); b.mesh.quaternion.set(q.x, q.y, q.z, q.w);
      if (p.y < this.stage.floorY - 5) { b.rb.setTranslation({ x: 0, y: this.stage.floorY + 3, z: 0 }, true); b.placed = false; }
    }

    // spontaneous conversations (also when you're around)
    this.convoCd -= dt;
    if (!this.convo && this.convoCd <= 0 && this.llm.available && people.length >= 2) {
      const a = people[Math.floor(Math.random() * people.length)];
      const b = people.filter((x) => x !== a).sort((x, y) => x.root.position.distanceTo(a.root.position) - y.root.position.distanceTo(a.root.position))[0];
      if (a.state === 'alive' && b.state === 'alive') {
        a.goal = b.root.position.clone().add(new THREE.Vector3(Math.sign(a.root.position.x - b.root.position.x) * b.bodySize * 0.9 || 0.8, 0, 0));
        setTimeout(() => { if (a.alive && b.alive && !this.convo) void this.converse(a, b); }, 1800);
        this.convoCd = 30;
      }
    }

    if (!this.active) return;
    if (!this.bricks.length) this.spawnPile();

    for (const c of people) {
      if (c.state !== 'alive' || c.chatWith) continue;
      const m = this.mind(c);
      m.energy = Math.max(0, Math.min(1, m.energy + (m.task?.act === 'rest' ? 0.12 : -0.012) * dt));
      if (!m.task) {
        const act = this.choose(c, m);
        m.task = { act, t: 0, s: this.stateOf(c, m) };
        if (act === 'dance') c.emote = { kind: 'dance', t: 3 };
        if (act === 'rest') c.emote = { kind: 'sleep', t: 5 };
        if (act === 'wander') c.goal = new THREE.Vector3(rand(-this.stage.halfW + 1, this.stage.halfW - 1), 0, rand(-1.2, 1.2));
        if (act === 'chat') {
          const friend = people.filter((x) => x !== c && x.state === 'alive' && !x.chatWith)[0];
          if (friend && this.llm.available && !this.convo) {
            c.goal = friend.root.position.clone().add(new THREE.Vector3(c.root.position.x < friend.root.position.x ? -friend.bodySize : friend.bodySize, 0, 0));
            m.task.target = friend;
          } else { this.finish(c, -0.1); continue; }
        }
      }
      const task = m.task!;
      task.t += dt;
      const pos = c.root.position;
      switch (task.act) {
        case 'fetch': {
          const free = this.bricks.filter((b) => !b.held && !b.placed);
          if (!free.length) { this.finish(c, -0.2); break; }
          const b = free.reduce((x, y) => (vec(x.rb).distanceTo(pos) < vec(y.rb).distanceTo(pos) ? x : y));
          c.goal = vec(b.rb).setY(0);
          if (vec(b.rb).distanceTo(pos) < 0.5 + c.bodySize * 0.6) {
            b.rb.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
            b.held = c; m.carry = b;
            c.goal = null;
            this.finish(c, 0.3 + m.traits.builder * 0.3);
          }
          break;
        }
        case 'build': {
          if (!m.carry || !this.site) { this.finish(c, -0.2); break; }
          const slot = this.siteSlot();
          c.goal = new THREE.Vector3(slot.x - Math.sign(slot.x - pos.x || 1) * (c.bodySize * 0.55 + 0.2), 0, slot.z);
          if (Math.hypot(pos.x - slot.x, pos.z - slot.z) < c.bodySize * 0.6 + 0.45) {
            const before = this.towerHeight();
            this.place(c, m.carry); m.carry = null; m.placed++;
            c.goal = null;
            const h = this.towerHeight();
            let r = 1 + h * 0.15;
            if (h > this.bestHeight) {
              this.bestHeight = h; r += 1;
              // a new record makes everybody happy (shared reward → cooperation)
              for (const o of people) if (o !== c) this.reward(o, 0.5);
              if (h % 3 === 0) this.event(`the ${this.pattern} reached ${h} bricks`);
            }
            void before;
            c.emote = { kind: 'dance', t: 1.2 };
            this.finish(c, r);
          }
          break;
        }
        case 'chat': {
          const f = task.target;
          if (!f || !f.alive) { this.finish(c, -0.1); break; }
          if (pos.distanceTo(f.root.position) < c.bodySize + f.bodySize + 0.4 && !this.convo) {
            c.goal = null;
            void this.converse(c, f);
            m.task = null; // the conversation rewards when it ends
          }
          break;
        }
        case 'rest': if (task.t > 5) this.finish(c, 0.2 + m.traits.lazy * 0.5 + (m.energy < 0.4 ? 0.5 : 0)); break;
        case 'dance': if (task.t > 3) this.finish(c, 0.15 + m.traits.social * 0.2); break;
        case 'wander': if (!c.goal || task.t > 6) this.finish(c, 0.05); break;
        case 'mischief': {
          if (!this.site) { this.finish(c, -0.2); break; }
          c.goal = new THREE.Vector3(this.site.x - 0.6 * Math.sign(this.site.x - pos.x || 1), 0, this.site.z);
          if (Math.abs(pos.x - this.site.x) < 0.9) {
            // shove the top bricks and run
            const top = this.bricks.filter((b) => b.placed && !b.held).sort((a, b) => b.rb.translation().y - a.rb.translation().y).slice(0, 2);
            for (const b of top) b.rb.applyImpulse({ x: Math.sign(this.site.x - pos.x || 1) * 0.6, y: 0.4, z: rand(-0.2, 0.2) }, true);
            c.emote = { kind: 'dance', t: 1 };
            this.event(`${m.name} pushed the ${this.pattern}`);
            this.finish(c, 0.3 + m.traits.chaos);
          }
          break;
        }
      }
      if (m.task && m.task.t > 14) this.finish(c, -0.3);
    }

    // the tower fell? everyone feels it (the prankster a little less)
    const h = this.towerHeight();
    if (h < this.lastHeight - 2) {
      this.event(`the ${this.pattern} collapsed`);
      for (const c of people) { const m = this.mind(c); if (m.task) this.reward(c, -1 + m.traits.chaos * 0.8); }
      this.bestHeight = h;
    }
    this.lastHeight = h;
  }

  /** What each creature is up to (for little thought icons). */
  thought(c: Creature): Act | null { return this.minds.get(c)?.task?.act ?? null; }

  clear() {
    for (const b of this.bricks) { this.physics.world.removeRigidBody(b.rb); b.mesh.removeFromParent(); }
    this.bricks = []; this.site = null; this.bestHeight = 0;
  }
}

const vec = (rb: RAPIER.RigidBody) => { const p = rb.translation(); return new THREE.Vector3(p.x, p.y, p.z); };
