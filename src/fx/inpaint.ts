/**
 * Fills the hole a real object leaves behind when it "gets up", so the table behind it shows.
 * Row-wise mirrored fill keeps horizontal structure (table edges, wood grain, wall/table seam);
 * a push-pull pyramid fill backs it up where a row has no usable neighbours; then light
 * noise matches camera grain. Output alpha feathers into the untouched video.
 */
export interface Img { width: number; height: number; data: Uint8ClampedArray }

function pushPull(src: Float32Array, known: Float32Array, w: number, h: number, ch: number): Float32Array {
  // Build a pyramid of weighted averages, then fill unknowns top-down.
  const levels: { w: number; h: number; c: Float32Array; k: Float32Array }[] = [{ w, h, c: src, k: known }];
  while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
    const L = levels[levels.length - 1];
    const nw = Math.max(1, Math.ceil(L.w / 2)), nh = Math.max(1, Math.ceil(L.h / 2));
    const c = new Float32Array(nw * nh * ch), k = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      let ws = 0; const acc = new Float32Array(ch);
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const sx = Math.min(L.w - 1, x * 2 + dx), sy = Math.min(L.h - 1, y * 2 + dy);
        const kw = L.k[sy * L.w + sx];
        ws += kw;
        for (let q = 0; q < ch; q++) acc[q] += L.c[(sy * L.w + sx) * ch + q] * kw;
      }
      k[y * nw + x] = Math.min(1, ws);
      if (ws > 0) for (let q = 0; q < ch; q++) c[(y * nw + x) * ch + q] = acc[q] / ws;
    }
    levels.push({ w: nw, h: nh, c, k });
  }
  for (let li = levels.length - 2; li >= 0; li--) {
    const L = levels[li], U = levels[li + 1];
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
      const i = y * L.w + x;
      const kw = L.k[i];
      if (kw >= 1) continue;
      const ux = Math.min(U.w - 1, x >> 1), uy = Math.min(U.h - 1, y >> 1);
      for (let q = 0; q < ch; q++) L.c[i * ch + q] = L.c[i * ch + q] * kw + U.c[(uy * U.w + ux) * ch + q] * (1 - kw);
      L.k[i] = 1;
    }
  }
  return levels[0].c;
}

/**
 * @param img  crop of the frame (RGBA)
 * @param hole 1 where the object was (already dilated a little)
 * @returns RGBA patch: filled colours, alpha 255 inside the hole fading to 0 over `feather` px
 */
export function inpaint(img: Img, hole: Uint8Array, feather = 6, seed = 1): Img {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const rgb = new Float32Array(n * 3), known = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    rgb[i * 3] = data[i * 4]; rgb[i * 3 + 1] = data[i * 4 + 1]; rgb[i * 3 + 2] = data[i * 4 + 2];
    known[i] = hole[i] ? 0 : 1;
  }
  const smooth = pushPull(rgb.slice(), known.slice(), w, h, 3);
  const out = new Uint8ClampedArray(n * 4);
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967296) - 0.5; };

  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (!hole[y * w + x]) { x++; continue; }
      const x0 = x;
      while (x < w && hole[y * w + x]) x++;
      const x1 = x - 1;
      const span = x1 - x0 + 1;
      const hasL = x0 > 0, hasR = x1 < w - 1;
      for (let xi = x0; xi <= x1; xi++) {
        const i = y * w + xi;
        let r = 0, g = 0, b = 0, wsum = 0;
        // mirror the pixels just outside the hole, weighted by which side is closer
        if (hasL) {
          const mx = Math.max(0, x0 - 1 - ((xi - x0) % Math.max(1, Math.min(x0, span))));
          const j = y * w + mx;
          if (!hole[j]) { const wt = (x1 - xi + 1) / (span + 1); r += rgb[j * 3] * wt; g += rgb[j * 3 + 1] * wt; b += rgb[j * 3 + 2] * wt; wsum += wt; }
        }
        if (hasR) {
          const mx = Math.min(w - 1, x1 + 1 + ((x1 - xi) % Math.max(1, Math.min(w - 1 - x1, span))));
          const j = y * w + mx;
          if (!hole[j]) { const wt = (xi - x0 + 1) / (span + 1); r += rgb[j * 3] * wt; g += rgb[j * 3 + 1] * wt; b += rgb[j * 3 + 2] * wt; wsum += wt; }
        }
        const sm = [smooth[i * 3], smooth[i * 3 + 1], smooth[i * 3 + 2]];
        let fr = sm[0], fg = sm[1], fb = sm[2];
        if (wsum > 0) {
          // keep the mirrored texture's detail but pull its average toward the smooth fill
          const mix = 0.65;
          fr = (r / wsum) * mix + sm[0] * (1 - mix);
          fg = (g / wsum) * mix + sm[1] * (1 - mix);
          fb = (b / wsum) * mix + sm[2] * (1 - mix);
        }
        const nz = rnd() * 6;
        out[i * 4] = fr + nz; out[i * 4 + 1] = fg + nz; out[i * 4 + 2] = fb + nz; out[i * 4 + 3] = 255;
      }
    }
  }
  // vertical smoothing inside the hole removes row-to-row streaks
  const tmp = out.slice();
  for (let y = 1; y < h - 1; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!hole[i]) continue;
    for (let q = 0; q < 3; q++) out[i * 4 + q] = (tmp[(i - w) * 4 + q] + 2 * tmp[i * 4 + q] + tmp[(i + w) * 4 + q]) / 4;
  }
  // Outside the hole the patch is transparent (live video shows). The hole's own rim is
  // softened over `feather` px so the patch melts into the video instead of showing a seam.
  const f = Math.max(1, Math.round(feather / 2));
  for (let i = 0; i < n; i++) {
    if (!hole[i]) continue;
    let edge = 0;
    const x = i % w, y = (i / w) | 0;
    for (let k = 1; k <= f && !edge; k++) {
      if ((x - k >= 0 && !hole[i - k]) || (x + k < w && !hole[i + k]) || (y - k >= 0 && !hole[i - k * w]) || (y + k < h && !hole[i + k * w])) edge = k;
    }
    if (edge) out[i * 4 + 3] = Math.round(255 * Math.min(1, 0.25 + (0.75 * edge) / (f + 1)));
  }
  return { width: w, height: h, data: out };
}
