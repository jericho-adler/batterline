// Pixel-level work on the design raster: tone adjustments, shade separation
// and binary morphology. All masks are Uint8Array of 0/1, row-major, w*h.

/**
 * Turn RGBA into a luminance buffer (0 = black, 255 = white) plus a "solid"
 * mask of pixels that are opaque enough to count as part of the picture.
 */
export function lumaFromRGBA(data, w, h, { brightness = 0, contrast = 0, invert = false } = {}) {
  const n = w * h;
  const luma = new Float32Array(n);
  const solid = new Uint8Array(n);
  const c = Math.max(-254, Math.min(254, contrast * 2.55));
  const cf = (259 * (c + 255)) / (255 * (259 - c));
  const bOff = brightness * 2.55;
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3];
    if (a < 128) { luma[i] = 255; continue; }
    let l = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
    l = l * (a / 255) + 255 * (1 - a / 255); // composite partial alpha over white
    if (invert) l = 255 - l;
    l = (l - 128) * cf + 128 + bOff;
    luma[i] = l < 0 ? 0 : l > 255 ? 255 : l;
    solid[i] = 1;
  }
  return { luma, solid };
}

/** Separable box blur, run twice (close to a Gaussian). Radius in pixels. */
export function blur(src, w, h, r) {
  r = Math.round(r);
  if (r < 1) return src;
  let a = Float32Array.from(src);
  let b = new Float32Array(src.length);
  const pass = (from, to, horizontal) => {
    const len = horizontal ? w : h, lines = horizontal ? h : w;
    const step = horizontal ? 1 : w, lineStep = horizontal ? w : 1;
    const win = 2 * r + 1;
    for (let l = 0; l < lines; l++) {
      const base = l * lineStep;
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += from[base + Math.min(len - 1, Math.max(0, k)) * step];
      for (let i = 0; i < len; i++) {
        to[base + i * step] = acc / win;
        const add = Math.min(len - 1, i + r + 1), sub = Math.max(0, i - r);
        acc += from[base + add * step] - from[base + sub * step];
      }
    }
  };
  for (let it = 0; it < 2; it++) {
    pass(a, b, true);
    pass(b, a, false);
  }
  return a;
}

export function histogram(luma, solid) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < luma.length; i++) if (solid[i]) hist[luma[i] | 0]++;
  return hist;
}

/** Multi-level Otsu by dynamic programming: returns the last bin of each of K classes. */
function otsuEnds(hist, K) {
  const N = new Float64Array(257), S = new Float64Array(257);
  for (let i = 0; i < 256; i++) { N[i + 1] = N[i] + hist[i]; S[i + 1] = S[i] + i * hist[i]; }
  const cost = (a, b) => {
    const n = N[b + 1] - N[a];
    if (!n) return 0;
    const s = S[b + 1] - S[a];
    return (s * s) / n;
  };
  const dp = Array.from({ length: K + 1 }, () => new Float64Array(256).fill(-Infinity));
  const arg = Array.from({ length: K + 1 }, () => new Int16Array(256).fill(-1));
  for (let j = 0; j < 256; j++) dp[1][j] = cost(0, j);
  for (let k = 2; k <= K; k++) {
    for (let j = k - 1; j < 256; j++) {
      let best = -Infinity, bi = -1;
      for (let i = k - 2; i < j; i++) {
        const v = dp[k - 1][i] + cost(i + 1, j);
        if (v > best) { best = v; bi = i; }
      }
      dp[k][j] = best;
      arg[k][j] = bi;
    }
  }
  const ends = new Array(K);
  ends[K - 1] = 255;
  for (let k = K; k > 1; k--) ends[k - 2] = arg[k][ends[k - 1]];
  return ends;
}

// Tones closer than this (in 0–255 brightness) don't make two shades worth
// waiting between; splitting them only turns soft edges into fake shades.
const MIN_TONE_STEP = 20;

/** Merge neighbouring classes whose mean tones are too close; `fixedLast` keeps the last class (background) apart. */
function mergeClose(ends, hist, fixedLast) {
  const mean = (lo, hi) => {
    let n = 0, s = 0;
    for (let b = lo; b <= hi; b++) { n += hist[b]; s += b * hist[b]; }
    return n ? s / n : (lo + hi) / 2;
  };
  const e = ends.slice();
  for (;;) {
    const last = fixedLast ? e.length - 2 : e.length - 1; // index of the last mergeable class
    let worst = -1, gap = Infinity;
    for (let k = 0; k < last; k++) {
      const m0 = mean(k === 0 ? 0 : e[k - 1] + 1, e[k]);
      const m1 = mean(e[k] + 1, e[k + 1]);
      if (m1 - m0 < gap) { gap = m1 - m0; worst = k; }
    }
    if (worst < 0 || gap >= MIN_TONE_STEP) return e;
    e.splice(worst, 1); // class `worst` absorbs the next one
  }
}

/**
 * Pick shade cut points with multi-level Otsu (exact, by dynamic programming
 * over the 256-bin histogram). Each cut sits in the middle of the gap between
 * neighbouring classes so small tone shifts don't flip pixels, and tones
 * closer than MIN_TONE_STEP are kept as one shade (the spare shades come out
 * empty), so a two-tone picture traces the same at any shade count.
 *
 * With `background` on, one extra class is reserved for the lightest tones,
 * which get no batter (a picture on white paper). With it off (the picture
 * has its own transparent background) every opaque pixel gets batter and the
 * last cut is 256.
 * Returns `shades` ascending thresholds; the last one is the background cut.
 */
export function autoThresholds(hist, shades, { background = true } = {}) {
  let total = 0;
  for (let i = 0; i < 256; i++) total += hist[i];
  if (!total) return Array.from({ length: shades }, (_, i) => Math.round(((i + 1) * 255) / (shades + 1)));
  const K = background ? shades + 1 : shades;
  const ends = mergeClose(otsuEnds(hist, K), hist, background);
  const lastFilled = (lo, hi) => { for (let b = hi; b >= lo; b--) if (hist[b]) return b; return lo; };
  const firstFilled = (lo, hi) => { for (let b = lo; b <= hi; b++) if (hist[b]) return b; return hi; };
  const cutAfter = (k) => {
    const lo = k === 0 ? 0 : ends[k - 1] + 1;
    return Math.floor((lastFilled(lo, ends[k]) + firstFilled(ends[k] + 1, ends[k + 1])) / 2) + 1;
  };
  // inner cuts between the shade classes that survived merging
  const shadeClasses = background ? ends.length - 1 : ends.length;
  const t = [];
  for (let k = 0; k < shadeClasses - 1; k++) t.push(cutAfter(k));
  const bgCut = background ? Math.min(255, cutAfter(shadeClasses - 1)) : 256;
  // spare shades sit in a sliver just below the background cut (they stay empty)
  while (t.length < shades - 1) t.push(bgCut - (shades - 1 - t.length));
  t.push(bgCut);
  for (let j = 1; j < t.length; j++) if (t[j] <= t[j - 1]) t[j] = Math.min(bgCut, t[j - 1] + 1);
  return t;
}

/** Class per pixel: 0 = darkest shade … shades-1; 255 = background (no batter). */
export function classify(luma, solid, thresholds) {
  const n = luma.length, out = new Uint8Array(n).fill(255);
  const T = thresholds.length;
  for (let i = 0; i < n; i++) {
    if (!solid[i]) continue;
    const l = luma[i];
    for (let k = 0; k < T; k++) if (l < thresholds[k]) { out[i] = k; break; }
  }
  return out;
}

export function maskOf(cls, k) {
  const m = new Uint8Array(cls.length);
  for (let i = 0; i < cls.length; i++) m[i] = cls[i] === k ? 1 : 0;
  return m;
}

export function count(mask) {
  let c = 0;
  for (let i = 0; i < mask.length; i++) c += mask[i];
  return c;
}

// ---------------------------------------------------------------------------
// Euclidean distance transform (Felzenszwalb & Huttenlocher).

const INF = 1e20;

function dt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** Distance in pixels from every pixel to the nearest pixel where target is set. */
export function distanceTo(target, w, h) {
  const m = Math.max(w, h);
  const f = new Float64Array(m), d = new Float64Array(m), z = new Float64Array(m + 1);
  const v = new Int32Array(m);
  const out = new Float64Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = target[y * w + x] ? 0 : INF;
    dt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) out[y * w + x] = d[y];
  }
  const res = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = out[y * w + x];
    dt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) res[y * w + x] = Math.sqrt(d[x]);
  }
  return res;
}

export function not(mask) {
  const m = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) m[i] = mask[i] ? 0 : 1;
  return m;
}

export function erode(mask, w, h, r) {
  const d = distanceTo(not(mask), w, h);
  const m = new Uint8Array(mask.length);
  for (let i = 0; i < m.length; i++) m[i] = mask[i] && d[i] > r ? 1 : 0;
  return m;
}

export function dilate(mask, w, h, r) {
  const d = distanceTo(mask, w, h);
  const m = new Uint8Array(mask.length);
  for (let i = 0; i < m.length; i++) m[i] = d[i] <= r ? 1 : 0;
  return m;
}

export const open = (mask, w, h, r) => {
  const o = dilate(erode(mask, w, h, r), w, h, r);
  for (let i = 0; i < o.length; i++) o[i] &= mask[i];
  return o;
};

export const close = (mask, w, h, r) => erode(dilate(mask, w, h, r), w, h, r);

/** Set every background pixel that can't reach the image border. */
export function fillHoles(mask, w, h) {
  const reach = new Uint8Array(mask.length);
  const stack = [];
  const seed = (i) => { if (!mask[i] && !reach[i]) { reach[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w, y = (i / w) | 0;
    if (x > 0) seed(i - 1);
    if (x < w - 1) seed(i + 1);
    if (y > 0) seed(i - w);
    if (y < h - 1) seed(i + w);
  }
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < out.length; i++) out[i] = reach[i] ? 0 : 1;
  return out;
}

/** 8-connected components: labels (-1 = none), pixel area, coordinate sums, and whether each touches `avoid`. */
export function components(mask, w, h, avoid) {
  const labels = new Int32Array(mask.length).fill(-1);
  const area = [], sx = [], sy = [], touches = [];
  const stack = [];
  for (let i0 = 0; i0 < mask.length; i0++) {
    if (!mask[i0] || labels[i0] >= 0) continue;
    const id = area.length;
    let a = 0, X = 0, Y = 0, t = false;
    labels[i0] = id;
    stack.push(i0);
    while (stack.length) {
      const i = stack.pop();
      const x = i % w, y = (i / w) | 0;
      a++; X += x; Y += y;
      if (avoid && avoid[i]) t = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (mask[j] && labels[j] < 0) { labels[j] = id; stack.push(j); }
      }
    }
    area.push(a); sx.push(X); sy.push(Y); touches.push(t);
  }
  return { labels, area, sx, sy, touches };
}

/**
 * Anti-aliasing cleanup. A thin band of an in-between tone that runs along
 * the border between a darker tone and a lighter one (or the background) is
 * the soft edge of a shape, not a feature of its own. Its pixels are handed
 * to whichever neighbouring shade is nearest (never to the background).
 * Bands narrower than 2r px count.
 * Changes `cls` in place and returns how many pixels moved.
 */
export function absorbEdgeBands(cls, w, h, shades, r) {
  const n = cls.length;
  const moveIt = new Uint8Array(n);
  let moved = 0;
  for (let k = 1; k < shades; k++) {
    const mask = maskOf(cls, k);
    if (!count(mask)) continue;
    const kept = open(mask, w, h, r);
    const band = new Uint8Array(n);
    let nb = 0;
    for (let i = 0; i < n; i++) if (mask[i] && !kept[i]) { band[i] = 1; nb++; }
    if (!nb) continue;
    const comp = components(band, w, h);
    // Count band pixels touching a darker tone and a lighter one (or background).
    // A soft edge hugs its dark shape all the way along, so both counts are
    // similar. A thin line in its own tone touches darker shapes only where
    // it crosses them, and must stay.
    const darker = new Float64Array(comp.area.length), lighter = new Float64Array(comp.area.length);
    for (let i = 0; i < n; i++) {
      const id = comp.labels[i];
      if (id < 0) continue;
      const x = i % w, y = (i / w) | 0;
      let d = 0, l = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const c = cls[ny * w + nx];
        if (c < k) d = 1;
        else if (c > k) l = 1; // includes 255 = background
      }
      darker[id] += d;
      lighter[id] += l;
    }
    const isEdge = (id) => darker[id] > 0 && lighter[id] > 0 &&
      Math.min(darker[id], lighter[id]) >= 0.35 * Math.max(darker[id], lighter[id]);
    for (let i = 0; i < n; i++) {
      const id = comp.labels[i];
      if (id >= 0 && isEdge(id)) { moveIt[i] = 1; moved++; }
    }
  }
  if (!moved) return 0;
  // Multi-source flood from every batter pixel that stays: each moved pixel
  // takes the nearest kept shade. Background is never a source, so this only
  // ever changes a pixel's shade and never removes batter: a soft edge joins
  // its shape, and a washed-out hairline rejoins its own dark core.
  let frontier = [];
  for (let i = 0; i < n; i++) if (moveIt[i]) {
    const x = i % w, y = (i / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (!moveIt[j] && cls[j] !== 255) frontier.push(j);
    }
  }
  while (frontier.length) {
    const next = [];
    for (const j of frontier) {
      const x = j % w, y = (j / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const i = ny * w + nx;
        if (moveIt[i]) { cls[i] = cls[j]; moveIt[i] = 0; next.push(i); }
      }
    }
    frontier = next;
  }
  return moved;
}
