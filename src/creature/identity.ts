/**
 * What an object *is* shapes who its creature becomes: the 3D form (a mug is a cylinder, a phone
 * a thin slab, a watch a disc) and the pastimes its body suggests. Who it *is* — name, character, wishes,
 * voice — is not written anywhere: each creature makes that up itself when it wakes (society.ts).
 * Labels come from the on-device ImageNet classifier (e.g. "coffee mug", "digital watch").
 */
export type ShapeKind = 'cylinder' | 'slab' | 'disc' | 'round' | 'blob';
export type Hobby = 'sip' | 'tick' | 'selfie' | 'buzz' | 'read' | 'sunbathe' | 'roll' | 'workout' | 'type' | 'quack' | 'spin' | 'peek';

export interface Identity {
  kind: string;
  /** Short noun for prompts and UI ("mug", "watch"). */
  noun: string;
  nounFa: string;
  shape: ShapeKind;
  hobbies: Hobby[];
  /** Extra live facts for the prompt (time, battery…). */
  facts?: (fa: boolean) => string;
}

const hm = () => { const d = new Date(); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
const time = (fa: boolean) => (fa ? `الان ساعت ${hm()} است.` : `It is ${hm()} right now.`);
let level = -1;
const battery = (fa: boolean) => (level < 0 ? '' : fa ? `باتری‌ات ${level} درصد است.` : `Your battery is at ${level}%.`);
if (typeof navigator !== 'undefined' && 'getBattery' in navigator) {
  (navigator as unknown as { getBattery(): Promise<{ level: number }> }).getBattery().then((b) => { level = Math.round(b.level * 100); }).catch(() => {});
}

const TABLE: { re: RegExp; id: Identity }[] = [
  { re: /mug|cup|teapot|coffeepot|espresso/i, id: {
    kind: 'mug', nounFa: 'ماگ', noun: 'mug', shape: 'cylinder',
    hobbies: ['sip', 'spin', 'peek'] } },
  { re: /watch|clock|stopwatch|sundial|timer|compass/i, id: {
    kind: 'watch', nounFa: 'ساعت', noun: 'watch', shape: 'disc',
    hobbies: ['tick', 'spin', 'workout'], facts: time } },
  { re: /cellular|telephone|phone|ipod|hand-held computer|remote control|smartphone/i, id: {
    kind: 'phone', nounFa: 'گوشی موبایل', noun: 'phone', shape: 'slab',
    hobbies: ['selfie', 'buzz', 'spin'], facts: battery } },
  { re: /laptop|notebook|desktop computer|keyboard|typewriter|monitor|screen|modem|hard disc/i, id: {
    kind: 'computer', nounFa: 'کامپیوتر', noun: 'computer', shape: 'slab',
    hobbies: ['type', 'spin', 'peek'] } },
  { re: /mouse/i, id: {
    kind: 'mouse', nounFa: 'موس کامپیوتر', noun: 'computer mouse', shape: 'round',
    hobbies: ['roll', 'peek', 'spin'] } },
  { re: /book|binder|comic|envelope|menu|notebook|jacket/i, id: {
    kind: 'book', nounFa: 'کتاب', noun: 'book', shape: 'slab',
    hobbies: ['read', 'peek', 'sunbathe'] } },
  { re: /bottle|jug|pitcher|flask|can\b|beer|wine|pop|lotion|sunscreen|perfume|hair spray|pill|vase|candle|jar|shaker|thermos/i, id: {
    kind: 'bottle', nounFa: 'بطری', noun: 'bottle', shape: 'cylinder',
    hobbies: ['workout', 'sip', 'spin'] } },
  { re: /pot|plant|daisy|flower|cactus|bonsai|leaf/i, id: {
    kind: 'plant', nounFa: 'گلدون', noun: 'plant', shape: 'blob',
    hobbies: ['sunbathe', 'peek', 'spin'] } },
  { re: /apple|granny smith|orange|lemon|banana|strawberry|pineapple|pear|fig|pomegranate|peach|fruit|lime|mango/i, id: {
    kind: 'fruit', nounFa: 'میوه', noun: 'fruit', shape: 'round',
    hobbies: ['roll', 'sunbathe', 'spin'] } },
  { re: /ball|orange|globe|bubble/i, id: {
    kind: 'ball', nounFa: 'توپ', noun: 'ball', shape: 'round',
    hobbies: ['roll', 'workout', 'spin'] } },
  { re: /duck|drake|goose|bird|toy|teddy|doll|figurine|piggy|robin|chick/i, id: {
    kind: 'toy', nounFa: 'عروسک', noun: 'toy', shape: 'blob',
    hobbies: ['quack', 'spin', 'roll'] } },
  { re: /glasses|sunglass|spectacles|goggles/i, id: {
    kind: 'glasses', nounFa: 'عینک', noun: 'pair of glasses', shape: 'slab',
    hobbies: ['peek', 'read', 'spin'] } },
  { re: /pen|pencil|ballpoint|marker|crayon|brush|lipstick/i, id: {
    kind: 'pen', nounFa: 'خودکار', noun: 'pen', shape: 'cylinder',
    hobbies: ['type', 'spin', 'peek'] } },
  { re: /shoe|sneaker|loafer|sandal|boot|sock/i, id: {
    kind: 'shoe', nounFa: 'کفش', noun: 'shoe', shape: 'blob',
    hobbies: ['workout', 'spin', 'roll'] } },
  { re: /headphone|earphone|headset|speaker/i, id: {
    kind: 'headphones', nounFa: 'هدفون', noun: 'pair of headphones', shape: 'blob',
    hobbies: ['workout', 'spin', 'peek'] } },
  { re: /controller|joystick|gamepad/i, id: {
    kind: 'controller', nounFa: 'دسته‌ی بازی', noun: 'game controller', shape: 'blob',
    hobbies: ['type', 'spin', 'workout'] } },
  { re: /scissors|stapler|keys|screwdriver|hammer|wrench|tape/i, id: {
    kind: 'tool', nounFa: 'ابزار', noun: 'little tool', shape: 'blob',
    hobbies: ['workout', 'peek', 'spin'] } },
  { re: /box|carton|packet|crate|wallet|purse|bag|case/i, id: {
    kind: 'box', nounFa: 'جعبه', noun: 'box', shape: 'slab',
    hobbies: ['peek', 'spin', 'workout'] } },
];

export function identityOf(label: string | undefined | null): Identity {
  const l = (label ?? '').toLowerCase();
  for (const { re, id } of TABLE) if (re.test(l)) return id;
  const noun = l && l !== 'thing' && l !== 'doodle' ? l : 'little creature';
  return {
    kind: 'generic', noun, nounFa: 'موجود کوچولو', shape: 'blob',
    hobbies: ['spin', 'peek', 'roll'],
  };
}

