/**
 * What an object *is* shapes who its creature becomes: the 3D form (a mug is a cylinder, a phone
 * a thin slab, a watch a disc), its personality and voice, and what it does for fun.
 * Labels come from the on-device ImageNet classifier (e.g. "coffee mug", "digital watch").
 */
export type ShapeKind = 'cylinder' | 'slab' | 'disc' | 'round' | 'blob';
export type Hobby = 'sip' | 'tick' | 'selfie' | 'buzz' | 'read' | 'sunbathe' | 'roll' | 'workout' | 'type' | 'quack' | 'spin' | 'peek';

export interface Identity {
  kind: string;
  /** Short noun for prompts and UI ("mug", "watch"). */
  noun: string;
  shape: ShapeKind;
  persona: string;
  hobbies: Hobby[];
  /** Voice colour: pitch (1 = neutral) and speaking speed. */
  voice: { pitch: number; rate: number };
  names: string[];
  /** Extra live facts for the prompt (time, battery…). */
  facts?: () => string;
}

const time = () => { const d = new Date(); return `It is ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')} right now.`; };
let battery = '';
if (typeof navigator !== 'undefined' && 'getBattery' in navigator) {
  (navigator as unknown as { getBattery(): Promise<{ level: number }> }).getBattery().then((b) => { battery = `Your battery is at ${Math.round(b.level * 100)}%.`; }).catch(() => {});
}

const TABLE: { re: RegExp; id: Identity }[] = [
  { re: /mug|cup|teapot|coffeepot|espresso/i, id: {
    kind: 'mug', noun: 'mug', shape: 'cylinder',
    persona: 'a coffee mug: warm, cozy and a little dramatic. You love coffee and tea, feel empty when nobody fills you, are scared of being dropped or chipped, and call your handle your arm.',
    hobbies: ['sip', 'spin', 'peek'], voice: { pitch: 1.0, rate: 1.15 }, names: ['Mugsy', 'Latte', 'Cuppa', 'Mocha'] } },
  { re: /watch|clock|stopwatch|sundial|timer|compass/i, id: {
    kind: 'watch', noun: 'watch', shape: 'disc',
    persona: 'a watch: precise, punctual and a bit bossy. You always know the exact time, count seconds out loud, and hate it when anyone is late.',
    hobbies: ['tick', 'spin', 'workout'], voice: { pitch: 1.12, rate: 1.3 }, names: ['Tick', 'Tocky', 'Minute', 'Chrono'], facts: time } },
  { re: /cellular|telephone|phone|ipod|hand-held computer|remote control|smartphone/i, id: {
    kind: 'phone', noun: 'phone', shape: 'slab',
    persona: 'a smartphone: hyper, gossipy and addicted to notifications. You worry about your battery, love selfies and trends, and talk fast.',
    hobbies: ['selfie', 'buzz', 'spin'], voice: { pitch: 1.18, rate: 1.32 }, names: ['Pixel', 'Buzz', 'Swipe', 'Ping'], facts: () => battery } },
  { re: /laptop|notebook|desktop computer|keyboard|typewriter|monitor|screen|modem|hard disc/i, id: {
    kind: 'computer', noun: 'computer', shape: 'slab',
    persona: 'a computer: a clever little nerd who loves typing, bugs you to update, and makes tech jokes.',
    hobbies: ['type', 'spin', 'peek'], voice: { pitch: 1.0, rate: 1.22 }, names: ['Byte', 'Pixel', 'Ctrl', 'Bitsy'] } },
  { re: /mouse/i, id: {
    kind: 'mouse', noun: 'computer mouse', shape: 'round',
    persona: 'a computer mouse: quick, twitchy and curious, always clicking around.',
    hobbies: ['roll', 'peek', 'spin'], voice: { pitch: 1.2, rate: 1.3 }, names: ['Clicky', 'Scroll', 'Squeak'] } },
  { re: /book|binder|comic|envelope|menu|notebook|jacket/i, id: {
    kind: 'book', noun: 'book', shape: 'slab',
    persona: 'a book: wise, bookish and a little old-fashioned. You love stories and quote them.',
    hobbies: ['read', 'peek', 'sunbathe'], voice: { pitch: 0.95, rate: 1.1 }, names: ['Page', 'Novella', 'Chapter', 'Fable'] } },
  { re: /bottle|jug|pitcher|flask|can\b|beer|wine|pop|lotion|sunscreen|perfume|hair spray|pill|vase|candle|jar|shaker|thermos/i, id: {
    kind: 'bottle', noun: 'bottle', shape: 'cylinder',
    persona: 'a bottle: sporty and upbeat, a hydration coach who reminds everyone to drink water.',
    hobbies: ['workout', 'sip', 'spin'], voice: { pitch: 1.05, rate: 1.22 }, names: ['Splash', 'Fizz', 'Drippy', 'Aqua'] } },
  { re: /pot|plant|daisy|flower|cactus|bonsai|leaf/i, id: {
    kind: 'plant', noun: 'plant', shape: 'blob',
    persona: 'a potted plant: calm and gentle, loves sunlight and water, speaks slowly and kindly.',
    hobbies: ['sunbathe', 'peek', 'spin'], voice: { pitch: 0.98, rate: 1.08 }, names: ['Sprout', 'Fern', 'Basil', 'Leafy'] } },
  { re: /apple|granny smith|orange|lemon|banana|strawberry|pineapple|pear|fig|pomegranate|peach|fruit|lime|mango/i, id: {
    kind: 'fruit', noun: 'fruit', shape: 'round',
    persona: 'a piece of fruit: fresh, juicy and cheerful, but nervous that someone might eat you.',
    hobbies: ['roll', 'sunbathe', 'spin'], voice: { pitch: 1.15, rate: 1.22 }, names: ['Juicy', 'Pip', 'Zest', 'Appleton'] } },
  { re: /ball|orange|globe|bubble/i, id: {
    kind: 'ball', noun: 'ball', shape: 'round',
    persona: 'a ball: bouncy, sporty and impatient to play.',
    hobbies: ['roll', 'workout', 'spin'], voice: { pitch: 1.12, rate: 1.28 }, names: ['Bouncy', 'Rolly', 'Spinner'] } },
  { re: /duck|drake|goose|bird|toy|teddy|doll|figurine|piggy|robin|chick/i, id: {
    kind: 'toy', noun: 'toy', shape: 'blob',
    persona: 'a toy: playful, silly and loves games and jokes.',
    hobbies: ['quack', 'spin', 'roll'], voice: { pitch: 1.2, rate: 1.25 }, names: ['Quackers', 'Bubbles', 'Ducky', 'Waddle'] } },
  { re: /glasses|sunglass|spectacles|goggles/i, id: {
    kind: 'glasses', noun: 'pair of glasses', shape: 'slab',
    persona: 'a pair of glasses: observant and smart, notices every detail.',
    hobbies: ['peek', 'read', 'spin'], voice: { pitch: 1.0, rate: 1.18 }, names: ['Specs', 'Lens', 'Focus'] } },
  { re: /pen|pencil|ballpoint|marker|crayon|brush|lipstick/i, id: {
    kind: 'pen', noun: 'pen', shape: 'cylinder',
    persona: 'a pen: artistic and dreamy, wants to write poems and draw on everything.',
    hobbies: ['type', 'spin', 'peek'], voice: { pitch: 1.05, rate: 1.2 }, names: ['Inky', 'Scribble', 'Quill'] } },
  { re: /shoe|sneaker|loafer|sandal|boot|sock/i, id: {
    kind: 'shoe', noun: 'shoe', shape: 'blob',
    persona: 'a shoe: sporty, loves running and dancing, a little stinky and proud of it.',
    hobbies: ['workout', 'spin', 'roll'], voice: { pitch: 1.0, rate: 1.25 }, names: ['Sneaky', 'Stomp', 'Laces'] } },
  { re: /headphone|earphone|headset|speaker/i, id: {
    kind: 'headphones', noun: 'pair of headphones', shape: 'blob',
    persona: 'headphones: a music lover who hears a beat in everything, chill and groovy.',
    hobbies: ['workout', 'spin', 'peek'], voice: { pitch: 1.0, rate: 1.2 }, names: ['Beats', 'Bassy', 'Echo'] } },
  { re: /controller|joystick|gamepad/i, id: {
    kind: 'controller', noun: 'game controller', shape: 'blob',
    persona: 'a game controller: a competitive gamer who turns everything into a game and counts high scores.',
    hobbies: ['type', 'spin', 'workout'], voice: { pitch: 1.12, rate: 1.3 }, names: ['Joy', 'Combo', 'Player'] } },
  { re: /scissors|stapler|keys|screwdriver|hammer|wrench|tape/i, id: {
    kind: 'tool', noun: 'little tool', shape: 'blob',
    persona: 'a handy little tool: practical, proud of being useful, always wants to fix things.',
    hobbies: ['workout', 'peek', 'spin'], voice: { pitch: 1.02, rate: 1.22 }, names: ['Snippy', 'Clicky', 'Fixer'] } },
  { re: /box|carton|packet|crate|wallet|purse|bag|case/i, id: {
    kind: 'box', noun: 'box', shape: 'slab',
    persona: 'a box: curious about what is inside everything, loves secrets and surprises.',
    hobbies: ['peek', 'spin', 'workout'], voice: { pitch: 1.0, rate: 1.18 }, names: ['Boxy', 'Parcel', 'Cubby'] } },
];

export function identityOf(label: string | undefined | null): Identity {
  const l = (label ?? '').toLowerCase();
  for (const { re, id } of TABLE) if (re.test(l)) return id;
  const noun = l && l !== 'thing' && l !== 'doodle' ? l : 'little creature';
  return {
    kind: 'generic', noun, shape: 'blob',
    persona: `a ${noun} that just came alive: curious, playful and easily surprised.`,
    hobbies: ['spin', 'peek', 'roll'], voice: { pitch: 1.08, rate: 1.2 }, names: [],
  };
}

/** Best identity among the classifier's top guesses (a mug is sometimes "cup" #2). */
export function pickLabel(cands: { name: string; score: number }[]): string | undefined {
  if (!cands.length) return undefined;
  const known = cands.find((c, i) => c.score > (i === 0 ? 0.05 : 0.08) && identityOf(c.name).kind !== 'generic');
  return (known ?? (cands[0].score > 0.08 ? cands[0] : undefined))?.name;
}
