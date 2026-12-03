// Coverage check: how much of each shade's area the poured lines actually cover.
// node test/coverage.mjs
globalThis.self = globalThis;
await import('../src/vendor/clipper.js');
const { buildPlan, rasterPadding, SHADE_MAP } = await import('../src/core/plan.js');
const { lumaFromRGBA, classify } = await import('../src/core/raster.js');

function blob(W, H) {
  const d = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (x - W / 2) / (W * 0.48), dy = (y - H / 2) / (H * 0.48);
    const r = Math.hypot(dx, dy);
    if (r > 1) continue;
    const v = 40 + (1 - r) * 170;
    const i = (y * W + x) * 4;
    d[i] = v; d[i + 1] = v * 0.8; d[i + 2] = v * 0.6;
  }
  return d;
}

export function coverage(plan, raster, lw) {
  const { w, h, ppm, pad } = plan.raster;
  const cover = new Uint8Array(w * h);
  const r = (lw / 2) * ppm, r2 = r * r;
  const px = ([x, y]) => [x * ppm + pad, y * ppm + pad];
  const stamp = (a, b) => {
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - r)), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + r));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - r)), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + r));
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      let t = L2 ? ((x + 0.5 - a[0]) * dx + (y + 0.5 - a[1]) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = a[0] + dx * t - x - 0.5, ey = a[1] + dy * t - y - 0.5;
      if (ex * ex + ey * ey <= r2) cover[y * w + x] = 1;
    }
  };
  for (const g of plan.groups) for (const ph of ['lines', 'fills', 'base']) for (const p of g[ph]) {
    const q = p.map(px);
    if (q.length === 1) stamp(q[0], q[0]);
    for (let i = 1; i < q.length; i++) stamp(q[i - 1], q[i]);
  }
  let ink = 0, missed = 0, spill = 0;
  for (let i = 0; i < w * h; i++) {
    const inked = plan.classMap[i] !== 255;
    if (inked) { ink++; if (!cover[i]) missed++; } else if (cover[i]) spill++;
  }
  return { missedPct: (100 * missed) / ink, spillPct: (100 * spill) / ink, cover };
}

const s = {
  ppm: 3, shades: 4, thresholds: null, brightness: 0, contrast: 0, invert: false, smoothing: 0.3,
  mode: 'fill', fillPattern: 'rings', fillAngle: 23, thinDetails: true,
  base: 'none', baseMargin: 4, lineWidth: 6, curveTolerance: 0.35, minArea: 6,
};
const dw = 260, dh = 200;
const pad = rasterPadding(s);
const iw = dw * s.ppm, ih = dh * s.ppm, W = iw + 2 * pad, H = ih + 2 * pad;
const img = blob(iw, ih);
const data = new Uint8ClampedArray(W * H * 4);
for (let y = 0; y < ih; y++) data.set(img.subarray(y * iw * 4, (y + 1) * iw * 4), ((y + pad) * W + pad) * 4);
if (import.meta.url === `file://${process.argv[1]}`) for (const pattern of ['rings', 'zigzag']) {
  const t0 = Date.now();
  const plan = buildPlan({ data: data.slice(), width: W, height: H, ppm: s.ppm, pad }, { ...s, fillPattern: pattern });
  const c = coverage(plan, null, s.lineWidth);
  console.log(pattern.padEnd(7), `${Date.now() - t0} ms`, `missed ${c.missedPct.toFixed(2)}%`, `spill ${c.spillPct.toFixed(2)}%`, 'cuts', plan.thresholds.join(','));
  if (process.argv[2] === 'png') {
    const { writeFileSync } = await import('node:fs');
    // PGM dump: 0 = missed ink, 128 = covered ink, 255 = background
    const out = Buffer.alloc(plan.raster.w * plan.raster.h);
    for (let i = 0; i < out.length; i++) out[i] = plan.classMap[i] === 255 ? 255 : c.cover[i] ? 128 : 0;
    writeFileSync(`test/out/cover-${pattern}.pgm`, Buffer.concat([Buffer.from(`P5 ${plan.raster.w} ${plan.raster.h} 255\n`), out]));
  }
}
