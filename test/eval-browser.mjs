// Scoring harness, run inside a browser page (see test/eval.cjs).
// Pours a picture at a given size and settings, rasterises the batter as it
// will look once flipped (darkest shade in front, lines ~10% wider than
// poured), and compares that with the picture's own shades.

import '../src/vendor/clipper.js';
import { buildPlan, rasterPadding, SHADE_MAP } from '../src/core/plan.js';
import { distanceTo } from '../src/core/raster.js';
import { thin } from '../src/core/skeleton.js';
import { SAMPLE_SVG } from '../src/sample.js';

export const DEFAULTS = {
  brightness: 0, contrast: 0, smoothing: 0.3, invert: false,
  shades: 3, mode: 'fill', fillPattern: 'rings', fillAngle: 23, thinDetails: true,
  base: 'none', baseMargin: 4, baseSolid: true,
  lineWidth: 3.2, curveTolerance: 0.35, minArea: 6, thresholds: null,
};

export const SHADE_RGB = [[242, 215, 160], [220, 166, 92], [174, 106, 44], [95, 53, 20]];

const images = {};
export async function image(name) {
  if (images[name]) return images[name];
  const img = new Image();
  img.src = name === 'teddy'
    ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(SAMPLE_SVG)
    : `/test/${name}`;
  await img.decode();
  images[name] = img;
  return img;
}

/** Rasterise like the app does (same ppm rule and padding). */
function rasterize(img, W, s) {
  const H = W * (img.naturalHeight / img.naturalWidth);
  const ppm = Math.max(2, Math.min(4, Math.sqrt(1.8e6 / (W * H))));
  const pad = rasterPadding({ ...s, ppm });
  const iw = Math.max(4, Math.round(W * ppm)), ih = Math.max(4, Math.round(H * ppm));
  const cv = document.createElement('canvas');
  cv.width = iw + 2 * pad; cv.height = ih + 2 * pad;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, pad, pad, iw, ih);
  return { data: ctx.getImageData(0, 0, cv.width, cv.height).data, width: cv.width, height: cv.height, ppm, pad };
}

/** What shows on the flipped face: per pixel, the darkest shade whose batter reaches it (-1 = none). */
function visibleShade(plan, lw) {
  const { w, h, ppm, pad } = plan.raster;
  const vis = new Int8Array(w * h).fill(-1);
  const r = ((lw * 1.1) / 2) * ppm, r2 = r * r;
  for (const g of plan.groups) {
    for (const ph of ['lines', 'fills', 'base']) for (const p of g[ph]) {
      const q = p.map(([x, y]) => [x * ppm + pad, y * ppm + pad]);
      const segs = q.length === 1 ? [[q[0], q[0]]] : q.slice(1).map((b, i) => [q[i], b]);
      for (const [a, b] of segs) {
        const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - r)), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + r));
        const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - r)), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + r));
        const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const i = y * w + x;
          if (vis[i] >= g.shade) continue;
          let t = L2 ? ((x + 0.5 - a[0]) * dx + (y + 0.5 - a[1]) * dy) / L2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = a[0] + dx * t - x - 0.5, ey = a[1] + dy * t - y - 0.5;
          if (ex * ex + ey * ey <= r2) vis[i] = g.shade;
        }
      }
    }
  }
  return vis;
}

/**
 * Score one case. Target = the picture's shades before smoothing (soft edges
 * folded in). Returns metrics plus small PNGs of the target and the result.
 */
export async function runCase(c) {
  const img = await image(c.image);
  const s = { ...DEFAULTS, ...c.settings, returnTarget: true };
  const raster = rasterize(img, c.width, s);
  const t0 = performance.now();
  const plan = buildPlan(raster, { ...s, ppm: raster.ppm });
  const ms = performance.now() - t0;
  const vis = visibleShade(plan, s.lineWidth);
  const shadeOf = SHADE_MAP[s.shades];
  const tgt = plan.targetCls || plan.classMap;
  const { w, h } = plan.raster;
  const inter = [0, 0, 0, 0], uni = [0, 0, 0, 0], present = [0, 0, 0, 0];
  let ink = 0, correct = 0, wrong = 0, missed = 0, spill = 0;
  for (let i = 0; i < w * h; i++) {
    const T = tgt[i] === 255 ? -1 : shadeOf[tgt[i]];
    const V = vis[i];
    if (T >= 0) {
      ink++; present[T]++;
      if (V === T) correct++; else if (V < 0) missed++; else wrong++;
    } else if (V >= 0) spill++;
    for (let sh = 0; sh < 4; sh++) {
      const a = T === sh, b = V === sh;
      if (a && b) inter[sh]++;
      if (a || b) uni[sh]++;
    }
  }
  // Feature recall: every shape reduced to its centre line; how much of that
  // line gets batter of the right shade. Stray batter: a shade landing more
  // than ~half a line from anything of that shade in the picture.
  let skel = 0, skelHit = 0, stray = 0;
  const reach = 0.6 * s.lineWidth * plan.raster.ppm;
  for (let sh = 0; sh < 4; sh++) {
    if (!present[sh]) {
      for (let i = 0; i < w * h; i++) if (vis[i] === sh) stray++;
      continue;
    }
    const m = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) m[i] = tgt[i] !== 255 && shadeOf[tgt[i]] === sh ? 1 : 0;
    const sk = thin(m, w, h);
    // a centre-line pixel counts as poured if batter of its shade is within one
    // pixel (a slit under ~0.5 mm closes up as the batter spreads)
    for (let i = 0; i < w * h; i++) if (sk[i]) {
      skel++;
      const x = i % w, y = (i / w) | 0;
      let hit = false;
      for (let dy = -1; dy <= 1 && !hit; dy++) for (let dx = -1; dx <= 1 && !hit; dx++) {
        const j = (y + dy) * w + x + dx;
        if (vis[j] === sh) hit = true;
      }
      if (hit) skelHit++;
    }
    const d = distanceTo(m, w, h);
    for (let i = 0; i < w * h; i++) if (vis[i] === sh && d[i] > reach) stray++;
  }
  // Gaps inside the base pancake: griddle showing anywhere the base should cover.
  let baseArea = 0, baseGap = 0;
  if (plan.baseRegion) for (let i = 0; i < w * h; i++) if (plan.baseRegion[i]) { baseArea++; if (vis[i] < 0) baseGap++; }
  const shadesPresent = [0, 1, 2, 3].filter((sh) => present[sh] > ink * 0.01);
  const ious = shadesPresent.map((sh) => inter[sh] / uni[sh]);
  const pours = plan.groups.reduce((a, g) => a + g.lines.length + g.fills.length + g.base.length, 0);
  let batter = 0;
  for (const g of plan.groups) for (const ph of ['lines', 'fills', 'base']) for (const p of g[ph]) {
    for (let i = 1; i < p.length; i++) batter += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  }
  const metrics = {
    iou: ious.reduce((a, b) => a + b, 0) / Math.max(1, ious.length),
    minIou: Math.min(...ious),
    recall: skelHit / Math.max(1, skel), stray: stray / ink,
    baseGap: baseArea ? baseGap / baseArea : 0, baseGapPx: baseGap,
    correct: correct / ink, wrong: wrong / ink, missed: missed / ink, spill: spill / ink,
    pours, batter: Math.round(batter), ms: Math.round(ms),
  };
  const png = (fn) => {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      const sh = fn(i);
      const col = sh < 0 ? [38, 42, 46] : SHADE_RGB[sh];
      id.data[i * 4] = col[0]; id.data[i * 4 + 1] = col[1]; id.data[i * 4 + 2] = col[2]; id.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    return cv.toDataURL('image/png');
  };
  return {
    metrics,
    target: c.wantImages ? png((i) => (tgt[i] === 255 ? -1 : shadeOf[tgt[i]])) : null,
    result: c.wantImages ? png((i) => vis[i]) : null,
  };
}
