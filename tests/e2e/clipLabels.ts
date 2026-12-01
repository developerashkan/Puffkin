/**
 * One-time tool (run in the dev page): MobileCLIP text embeddings for the desk-object vocabulary,
 * computed in the browser and posted to a local receiver (scripts/receive.mjs) that writes
 * public/models/mobileclip_s0/labels.json. The app itself only ships the small image encoder.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export const LABELS: [string, string][] = [
  ['coffee mug', 'coffee mug'], ['tea cup', 'cup'], ['wristwatch', 'wristwatch'], ['smartwatch', 'digital watch'], ['alarm clock', 'alarm clock'],
  ['smartphone', 'cellular telephone'], ['mobile phone', 'cellular telephone'], ['TV remote control', 'remote control'], ['laptop', 'laptop'],
  ['computer keyboard', 'computer keyboard'], ['computer mouse', 'mouse'], ['book', 'book jacket'], ['stack of books', 'book jacket'],
  ['water bottle', 'water bottle'], ['soda can', 'can'], ['glass bottle', 'pop bottle'], ['jar', 'jar'], ['candle', 'candle'],
  ['potted plant', 'pot plant'], ['flower', 'daisy'], ['apple', 'apple'], ['orange', 'orange'], ['banana', 'banana'], ['lemon', 'lemon'],
  ['strawberry', 'strawberry'], ['tennis ball', 'tennis ball'], ['ball', 'ball'], ['rubber duck', 'duck toy'], ['teddy bear', 'teddy'],
  ['toy figure', 'toy'], ['plush toy', 'toy'], ['eyeglasses', 'glasses'], ['sunglasses', 'sunglasses'], ['pen', 'ballpoint pen'],
  ['pencil', 'pencil'], ['sneaker', 'sneaker'], ['cardboard box', 'box'], ['wallet', 'wallet'], ['headphones', 'headphones'],
  ['game controller', 'game controller'], ['lipstick', 'lipstick'], ['perfume bottle', 'perfume'], ['scissors', 'scissors'],
  ['stapler', 'stapler'], ['keys', 'keys'], ['human hand', 'hand'], ['person', 'person'], ['wooden table', 'table'],
];

export async function computeAndPost(url = 'http://127.0.0.1:5199/labels') {
  const T: any = await import('@huggingface/transformers');
  T.env.allowRemoteModels = true; T.env.allowLocalModels = false;
  const tok = await T.AutoTokenizer.from_pretrained('Xenova/mobileclip_s0');
  // full precision: the 8-bit MobileCLIP exports give near-random embeddings
  const model = await T.CLIPTextModelWithProjection.from_pretrained('Xenova/mobileclip_s0', { dtype: 'fp32', device: 'wasm' });
  const prompts = LABELS.map(([l]) => `a photo of a ${l}.`);
  const inputs = tok(prompts, { padding: 'max_length', truncation: true });
  const { text_embeds } = await model(inputs);
  const D = text_embeds.dims[1];
  const data = text_embeds.data as Float32Array;
  const emb = LABELS.map((_, i) => {
    const v = Array.from(data.slice(i * D, (i + 1) * D));
    const n = Math.hypot(...v);
    return v.map((x) => +(x / n).toFixed(5));
  });
  const body = JSON.stringify({ dim: D, labels: LABELS.map(([label, id]) => ({ label, id })), emb });
  const r = await fetch(url, { method: 'POST', body });
  return { ok: r.ok, dim: D, n: LABELS.length, bytes: body.length };
}
