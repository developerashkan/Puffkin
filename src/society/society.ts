import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Creature } from '../creature/creature';
import { RAPIER, type Physics } from '../world/physics';
import type { Stage } from '../world/stage';
import type { Hobby } from '../creature/identity';
import { inLanguage, type ChatMsg, type Ollama } from '../voice/llm';
import { CAST, type Voices, type VoiceStyle } from '../voice/tts';
import { rand } from '../util/math';

/**
 * A tiny society. Left alone, the creatures decide for themselves what to do — fetch bricks,
 * build, chat, nap, dance, wander, or make mischief — with a per-creature Q-learning policy
 * (softmax, so never fully predictable) shaped by each one's personality. Rewards come from what
 * actually happens in the physics world (a brick placed, a new height record, the tower falling).
 * Who they are, what they say, to whom, and whether they say anything at all is decided by each
 * creature itself through the local LLM: it invents its own name, character, wishes and voice when
 * it wakes, and then only gets facts (who is here, what just happened) — never lines or topics.
 */
type Act = 'fetch' | 'build' | 'chat' | 'rest' | 'dance' | 'wander' | 'mischief';
const ACTS: Act[] = ['fetch', 'build', 'chat', 'rest', 'dance', 'wander', 'mischief'];
const ALPHA = 0.25, GAMMA = 0.8;

export interface Traits { builder: number; social: number; lazy: number; chaos: number }
/** Who a creature decided to be when it woke up. Nothing here is written by us. */
export interface Soul { name: string; character: string; wish: string; talks: string }
type Lang = 'en' | 'fa';
export interface Mind {
  label: string; traits: Traits; voice: VoiceStyle;
  soul: Partial<Record<Lang, Soul>>;
  /** Seconds until it next stops to think about what it wants. */
  thinkIn: number;
  memory: ChatMsg[];
  q: Map<string, number[]>;
  energy: number;
  task: { act: Act; t: number; s: string; target?: Creature } | null;
  carry: Brick | null;
  placed: number;
}
interface Brick { mesh: THREE.Mesh; rb: RAPIER.RigidBody; held: Creature | null; placed: boolean }
export interface Bubble { c: Creature; text: string; t: number; dur: number }

const HOBBIES: Hobby[] = ['sip', 'tick', 'selfie', 'buzz', 'read', 'sunbathe', 'roll', 'workout', 'type', 'quack', 'spin', 'peek'];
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
  events: { en: string; fa: string }[] = [];
  private clock = 0;
  private keenUntil = 0;
  private bestHeight = 0;
  private lastHeight = 0;
  private convo: { a: Creature; b: Creature } | null = null;
  private convoCd = 6;
  lang: 'en' | 'fa' = 'en';
  onSay: (c: Creature, text: string) => void = () => {};
  /** No system voice for this language: speak in creature babble instead (subtitles show the words). */
  onBabble: (c: Creature, seconds: number) => void = () => {};
  /** Nothing is left to say over each other: one voice at a time. */
  private floor: Promise<void> = Promise.resolve();
  private hush = 0;
  /** Seconds the creatures keep quiet because the human is talking. */
  private hushT = 0;

  constructor(private stage: Stage, private physics: Physics, private llm: Ollama, private voices: Voices) {}

  // ---------------- minds ----------------

  mind(c: Creature): Mind {
    let m = this.minds.get(c);
    if (!m) {
      const t: Traits = { builder: rand(0, 1), social: rand(0, 1), lazy: rand(0, 1), chaos: rand(0, 0.8) };
      m = {
        label: c.identity.noun, traits: t, voice: this.voices.cast(c.id), soul: {}, thinkIn: rand(4, 8),
        memory: [], q: new Map(), energy: rand(0.5, 1), task: null, carry: null, placed: 0,
      };
      this.minds.set(c, m);
    }
    return m;
  }

  /** Something happened (told in both languages). Whoever it happened to soon thinks about it. */
  event(en: string, fa: string, who?: Creature) {
    this.events.push({ en, fa }); if (this.events.length > 6) this.events.shift();
    if (who) { const m = this.mind(who); m.thinkIn = Math.min(m.thinkIn, 0.4); }
  }

  private noun(c: Creature, l: Lang) { return l === 'fa' ? c.identity.nounFa : c.identity.noun; }

  /** The moment it wakes: the creature itself decides who it is. */
  private async birth(c: Creature, l: Lang) {
    const m = this.mind(c);
    const others = [...this.minds].filter(([x]) => x !== c).map(([x, o]) => `${o.soul[l]?.name ?? x.name}: ${o.soul[l]?.character ?? ''}`).join(' | ');
    const fa = l === 'fa';
    const ask = fa
      ? `تو تا یک لحظه پیش یک ${this.noun(c, l)} معمولی روی میز یک آدم بودی و همین الان زنده شدی. هیچ‌کس برایت شخصیتی ننوشته؛ خودت تصمیم بگیر کی هستی. آزادِ آزادی: مهربان، غرغرو، خجالتی، فیلسوف، لاف‌زن، رؤیایی یا هر چیز عجیب دیگری. کلیشه نباش و مجبور نیستی فقط درباره‌ی ${this.noun(c, l)} بودن حرف بزنی. ${others ? `این‌ها قبلاً هستند، شبیهشان نباش: ${others}.` : ''} همه چیز را به فارسی خودمانی بنویس. name: یک اسم فارسی کوتاه. character: یک جمله. wish: چیزی که ته دلت می‌خواهی. talks: چطور حرف می‌زنی.`
      : `A moment ago you were an ordinary ${this.noun(c, l)} on someone's desk; you just came alive. Nobody has written a personality for you: decide for yourself who you are. Anything goes: kind, grumpy, shy, a philosopher, a show-off, a dreamer, something stranger. Avoid clichés; you don't have to be all about being a ${this.noun(c, l)}. ${others ? `These already exist, don't be like them: ${others}.` : ''} Answer in English. name: short. character: one sentence. wish: what you secretly want. talks: how you talk.`;
    const r = await this.llm.json<Soul & { voice: string; loves: string[] }>([{ role: 'user', content: ask }], {
      type: 'object', required: ['name', 'character', 'wish', 'talks', 'voice', 'loves'],
      properties: {
        name: { type: 'string', maxLength: 16 }, character: { type: 'string', maxLength: 160 }, wish: { type: 'string', maxLength: 120 }, talks: { type: 'string', maxLength: 100 },
        voice: { type: 'string', enum: CAST.map((v) => v.key) }, loves: { type: 'array', maxItems: 3, items: { type: 'string', enum: HOBBIES } },
      },
    });
    if (!r || !c.alive || !inLanguage(`${r.name} ${r.character}`, l)) { m.thinkIn = 6; return; }
    m.soul[l] = { name: r.name.trim(), character: r.character, wish: r.wish, talks: r.talks };
    c.name = r.name.trim();
    m.voice = this.voices.cast(c.id, r.voice);
    c.likes = (r.loves ?? []).filter((h): h is Hobby => HOBBIES.includes(h as Hobby));
    m.thinkIn = rand(0.5, 2);
  }

  /** What it knows right now. Facts only; what to make of them is up to the creature. */
  private now(c: Creature, l: Lang): string {
    const fa = l === 'fa', o: string[] = [];
    const friends = [...this.minds].filter(([x]) => x !== c && x.alive && !x.piece).map(([x, m]) => `${m.soul[l]?.name ?? x.name} (${this.noun(x, l)})`);
    o.push(friends.length ? (fa ? `کسانی که این‌جا هستند: ${friends.join('، ')}.` : `Here with you: ${friends.join(', ')}.`) : fa ? 'غیر از تو و آن آدم کسی این‌جا نیست.' : 'Only you and the human are here.');
    o.push(this.alone > 4 ? (fa ? 'آدم رفته و حواسش به شما نیست.' : 'The human is away.') : fa ? 'آدم همین‌جا روبه‌رویت است.' : 'The human is right in front of you.');
    const md = c.mood;
    if (md < -0.5) o.push(fa ? 'خیلی عصبانی و دلخوری (آدم زدت).' : 'You are very angry and hurt (the human hit you).');
    else if (md < -0.2) o.push(fa ? 'کمی دلخوری.' : 'You are a bit upset.');
    else if (md > 0.4) o.push(fa ? 'حالت خیلی خوب است.' : 'You feel great.');
    const h = this.towerHeight();
    if (h > 0) o.push(fa ? `چیزی که با آجرها ساخته‌اید ${h} آجر بلندی دارد.` : `What you built from bricks is ${h} high.`);
    const f = c.identity.facts?.(fa); if (f) o.push(f);
    if (this.events.length) o.push((fa ? 'تازه اتفاق افتاده: ' : 'Just happened: ') + this.events.map((e) => e[l]).join(fa ? '؛ ' : '; ') + '.');
    return o.join(' ');
  }

  private system(c: Creature, l: Lang): ChatMsg {
    const m = this.mind(c), s = m.soul[l], n = this.noun(c, l);
    // the part that never changes first: Ollama reuses a repeated prefix, so replies start sooner
    const who = l === 'fa'
      ? `تو ${s ? `«${s.name}» هستی، ` : ''}یک ${n} که زنده شده و روی میز یک آدم زندگی می‌کند.${s ? ` ${s.character} چیزی که ته دلت می‌خواهی: ${s.wish}. طرز حرف زدنت: ${s.talks}.` : ''} `
        + 'متن از پیش نوشته‌ای نداری؛ هر چه واقعاً به ذهنت می‌رسد بگو. می‌توانی موافق باشی یا نباشی، سؤال بپرسی، شوخی کنی، خاطره بگویی، موضوع را عوض کنی یا خیلی کوتاه جواب بدهی. حرف‌های قبلی را تکرار نکن و خودت را دوباره معرفی نکن. '
        + 'فقط و فقط به فارسیِ خودمانی و گفتاری حرف بزن، همان‌طور که آدم‌ها بلند حرف می‌زنند؛ یک تا سه جمله. هیچ کلمه‌ی انگلیسی، ایموجی یا توضیح صحنه ننویس.'
      : `You are ${s ? `${s.name}, ` : ''}a ${n} that came alive and lives on someone's desk.${s ? ` ${s.character} What you secretly want: ${s.wish}. How you talk: ${s.talks}.` : ''} `
        + 'You have no script: say whatever really comes to mind. Agree or disagree, ask, joke, remember something, change the subject, or answer very briefly. Never repeat yourself or introduce yourself again. '
        + 'Talk in casual spoken English, the way people talk out loud; one to three sentences. No emojis or stage directions.';
    return { role: 'system', content: `${who}\n${this.now(c, l)}` };
  }

  /** What it remembers in this language (an old chat in the other one would pull it back). */
  private recall(m: Mind, l: Lang, n: number) { return m.memory.filter((x) => inLanguage(x.content, l)).slice(-n); }
  private remember(m: Mind, msg: ChatMsg) { m.memory.push(msg); if (m.memory.length > 40) m.memory.splice(0, m.memory.length - 40); }

  // ---------------- talking ----------------

  /** Creatures working out what to say (a "…" thought over them). */
  thinking = new Set<Creature>();
  /** Time from the human's words to the first sentence being ready, ms (harness). */
  lastReplyMs = 0;
  /** Spoken lines (harness): text, when the voice started, and whether a real voice spoke it. */
  spoken: { text: string; voiced: boolean; startMs: number; lang: Lang; who: number }[] = [];
  /** Lines thrown away for being in the wrong language (harness). */
  rejected = 0;

  /** The human starts talking: everyone lets them. */
  listen() { this.hush++; this.hushT = 9; this.voices.stop(); }

  /** The human spoke to a creature; it answers in `l`. */
  async userSaid(text: string, c: Creature, l: Lang = this.lang): Promise<boolean> {
    const m = this.mind(c);
    this.remember(m, { role: 'user', content: text });
    m.thinkIn = rand(10, 18);
    this.thinking.add(c);
    const t0 = performance.now();
    try {
      const said = await this.speakUp(c, l, [this.system(c, l), ...this.recall(m, l, 12)], () => { this.lastReplyMs = performance.now() - t0; this.thinking.delete(c); });
      return !!said;
    } finally { this.thinking.delete(c); }
  }

  /** Generate and say something, sentence by sentence. Never lets the wrong language through. */
  private async speakUp(c: Creature, l: Lang, msgs: ChatMsg[], onFirst?: () => void): Promise<string | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const extra: ChatMsg[] = attempt ? [{ role: 'system', content: l === 'fa' ? 'جواب را فقط به زبان فارسی و با الفبای فارسی بنویس. انگلیسی ممنوع.' : 'Answer in English only.' }] : [];
      const parts: string[] = [];
      let q = Promise.resolve();
      for await (const s of this.llm.stream([...msgs, ...extra])) {
        if (!inLanguage(s, l)) { this.rejected++; break; }
        if (!parts.length) onFirst?.();
        parts.push(s);
        q = this.utter(c, s, l, q);
        if (parts.length >= 4) break;
      }
      if (parts.length) {
        this.remember(this.mind(c), { role: 'assistant', content: parts.join(' ') });
        await q;
        return parts.join(' ');
      }
      if (this.llm.lastError) return null;
    }
    return null;
  }

  /** Say one sentence after `before` (prepared meanwhile, so sentences flow). */
  private utter(c: Creature, text: string, l: Lang, before: Promise<void>): Promise<void> {
    const voiced = this.voices.canSpeak(text), token = this.hush;
    const ready = voiced ? this.voices.prepare(text, this.mind(c).voice) : Promise.resolve(null);
    const run = async () => {
      await before;
      const play = await ready;
      if (!c.alive || token !== this.hush) return;
      const turn = this.floor;
      let free = () => {};
      this.floor = new Promise((r) => { free = r; });
      await turn;
      try {
        if (!c.alive || token !== this.hush) return;
        let dur = Math.max(1.4, text.length * 0.075);
        this.bubbles = this.bubbles.filter((b) => b.c !== c);
        const bubble: Bubble = { c, text, t: 0, dur: dur + 0.8 };
        this.bubbles.push(bubble);
        this.onSay(c, text);
        this.spoken.push({ text, voiced: !!play, startMs: performance.now(), lang: l, who: c.id });
        if (this.spoken.length > 40) this.spoken.shift();
        if (play) await play((s) => { dur = s; c.talk(s); bubble.t = 0; bubble.dur = s + 1.2; });
        else { c.talk(dur); this.onBabble(c, dur); await new Promise((r) => setTimeout(r, dur * 1000)); }
      } finally { free(); }
    };
    return run();
  }

  /** Left to itself, a creature decides what to do next: speak, go to someone, play, rest, or nothing. */
  private async wonder(c: Creature, l: Lang, people: Creature[]) {
    const m = this.mind(c), fa = l === 'fa';
    const friends = people.filter((x) => x !== c && x.state === 'alive' && !x.chatWith);
    const nameOf = (x: Creature) => this.mind(x).soul[l]?.name ?? x.name;
    const ask = fa
      ? `همین حالا دلت می‌خواهد چه کار کنی؟ کاملاً آزادی؛ می‌توانی هیچ کاری هم نکنی. do: یکی از کارها. to: اگر با دوستی حرف می‌زنی اسمش. say: اگر حرفی داری همان جمله‌ای که بلند می‌گویی (فارسی خودمانی)، وگرنه خالی.`
      : `What do you feel like doing right now? You are completely free, doing nothing is fine. do: one of the actions. to: the friend's name if you talk to one. say: the words you say out loud if you have any, otherwise empty.`;
    this.thinking.add(c);
    const r = await this.llm.json<{ do: string; to: string; say: string }>([this.system(c, l), ...this.recall(m, l, 6), { role: 'user', content: ask }], {
      type: 'object', required: ['do', 'to', 'say'],
      properties: { do: { type: 'string', enum: [...(friends.length ? ['talk_to_friend'] : []), 'talk_to_human', 'talk_to_self', 'play', 'explore', 'build', 'rest', 'nothing'] }, to: { type: 'string', enum: ['', ...friends.map(nameOf)] }, say: { type: 'string', maxLength: 220 } },
    }).finally(() => this.thinking.delete(c));
    m.thinkIn = rand(9, 24);
    if (!r || !c.alive || c.state !== 'alive') return;
    const line = (r.say ?? '').trim();
    const ok = line.length > 1 && inLanguage(line, l);
    if (line.length > 1 && !ok) this.rejected++;
    const friend = friends.find((x) => nameOf(x) === r.to) ?? friends[0];
    if (r.do === 'talk_to_friend' && friend && ok) return void this.converse(c, friend, line, l);
    if (r.do === 'play') c.startHobby();
    else if (r.do === 'rest') { c.emote = { kind: 'sleep', t: rand(4, 7) }; m.energy = 1; }
    else if (r.do === 'explore' && !m.task) c.goal = new THREE.Vector3(rand(-this.stage.halfW + 1, this.stage.halfW - 1), 0, rand(-1.2, 1.2));
    else if (r.do === 'build') { if (!this.bricks.length) this.spawnPile(); this.keenUntil = this.clock + 25; }
    if (ok && r.do !== 'nothing') { this.remember(m, { role: 'assistant', content: line }); await this.utter(c, line, l, Promise.resolve()); }
  }

  /** Two creatures talk for as long as they both feel like it. */
  private async converse(a: Creature, b: Creature, opener: string, l: Lang) {
    this.convo = { a, b };
    a.goal = b.root.position.clone().add(new THREE.Vector3(Math.sign(a.root.position.x - b.root.position.x) * b.bodySize * 0.9 || 0.8, 0, 0));
    await new Promise((r) => setTimeout(r, 1200));
    a.goal = null; a.chatWith = b; b.chatWith = a;
    try {
      this.remember(this.mind(a), { role: 'assistant', content: opener });
      await this.utter(a, opener, l, Promise.resolve());
      let last = opener, speaker = b, listener = a;
      const token = this.hush;
      for (let i = 0; i < 8; i++) {
        if (!speaker.alive || !listener.alive || token !== this.hush) return;
        const ms = this.mind(speaker), who = this.mind(listener).soul[l]?.name ?? listener.name;
        const heard: ChatMsg = { role: 'user', content: l === 'fa' ? `${who} به تو گفت: ${last}` : `${who} said to you: ${last}` };
        this.thinking.add(speaker);
        const r = await this.llm.json<{ say: string; done: boolean }>([this.system(speaker, l), ...this.recall(ms, l, 8), heard], {
          type: 'object', required: ['say', 'done'], properties: { say: { type: 'string', maxLength: 240 }, done: { type: 'boolean' } },
        }).finally(() => this.thinking.delete(speaker));
        const line = (r?.say ?? '').trim();
        if (line.length < 2) return;
        if (!inLanguage(line, l)) { this.rejected++; return; }
        this.remember(ms, heard); this.remember(ms, { role: 'assistant', content: line });
        await this.utter(speaker, line, l, Promise.resolve());
        if (r!.done && i > 0) return;
        last = line; [speaker, listener] = [listener, speaker];
      }
    } finally {
      a.chatWith = null; b.chatWith = null;
      this.convo = null;
      this.convoCd = rand(8, 16);
      for (const c of [a, b]) { const m = this.minds.get(c); if (m) m.thinkIn = rand(10, 20); this.reward(c, 0.4 + (m?.traits.social ?? 0) * 0.6); }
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
    this.event('a pile of clay bricks appeared', 'یک کپه آجر گِلی پیدا شد');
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
    for (const [c, m] of [...this.minds]) if (!creatures.includes(c) || !c.alive) { this.voices.release(c.id); this.drop(m); this.minds.delete(c); }
    this.alone = handsPresent ? 0 : this.alone + dt;
    for (const b of this.bubbles) b.t += dt;
    this.bubbles = this.bubbles.filter((b) => b.t < b.dur && b.c.alive);
    const people = creatures.filter((c) => c.alive && !c.piece && c.rb);
    const wasActive = this.active;
    this.active = this.alone > 6 && people.length > 0;
    if (this.active && !wasActive) this.event('the human went away', 'آدم رفت');
    if (!this.active && wasActive) {
      for (const c of people) { const m = this.mind(c); this.drop(m); m.task = null; c.goal = null; c.sayHi(); }
      this.event('the human came back', 'آدم برگشت');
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

    // minds: one thought at a time, in turn, whether or not you are around
    this.clock += dt; this.convoCd -= dt;
    for (const c of people) this.mind(c).thinkIn -= dt;
    if (this.llm.available && this.llm.inFlight === 0 && !this.convo && this.hushT <= 0) {
      const l = this.lang;
      const newborn = people.find((c) => !this.mind(c).soul[l] && this.mind(c).thinkIn <= 4);
      if (newborn) { this.mind(newborn).thinkIn = 20; void this.birth(newborn, l); }
      else {
        const due = people.filter((c) => c.state === 'alive' && this.mind(c).thinkIn <= 0 && !this.bubbles.some((b) => b.c === c)).sort((x, y) => this.mind(x).thinkIn - this.mind(y).thinkIn)[0];
        if (due) { this.mind(due).thinkIn = 30; void this.wonder(due, l, people); }
      }
    }
    this.hushT -= dt;

    if (!this.active && this.clock > this.keenUntil) return;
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
              if (h % 3 === 0) this.event(`the ${this.pattern} reached ${h} bricks`, `ساختمان به ${h} آجر رسید`);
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
            m.thinkIn = 0; this.finish(c, 0.1);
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
            this.event(`${c.name} pushed the ${this.pattern}`, `${c.name} ساختمان را هل داد`);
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
      this.event(`the ${this.pattern} collapsed`, 'ساختمان فرو ریخت');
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
