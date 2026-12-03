// Voids inside the base outline: solid vs gap-only. node test/base-voids.mjs
globalThis.self = globalThis;
await import('../src/vendor/clipper.js');
const { buildPlan, rasterPadding } = await import('../src/core/plan.js');
const { close, fillHoles } = await import('../src/core/raster.js');
const { coverage } = await import('./coverage.mjs');

// Block letters with counters (like E, O, R) plus a star, on white.
function letters(W, H) {
  const d = new Uint8ClampedArray(W * H * 4).fill(255);
  const rect = (x0, y0, x1, y1, v) => {
    for (let y = Math.max(0, y0 | 0); y < Math.min(H, y1); y++) for (let x = Math.max(0, x0 | 0); x < Math.min(W, x1); x++) {
      const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = v;
    }
  };
  const u = W / 60, t = 2.2 * u, top = 4 * u, bot = H - 4 * u;
  let x = 3 * u;
  const glyph = (parts) => { for (const [a, b, c, e] of parts) rect(x + a * u, top + b * (bot - top), x + c * u, top + e * (bot - top), 70); x += 11 * u; };
  glyph([[0, 0, 2.2, 1], [0, 0, 9, 0.22], [0, 0.39, 7, 0.61], [0, 0.78, 9, 1]]);            // E
  glyph([[0, 0, 2.2, 1], [6.8, 0, 9, 1], [0, 0, 9, 0.22], [0, 0.78, 9, 1]]);                // O
  glyph([[0, 0, 2.2, 1], [0, 0, 9, 0.22], [6.8, 0, 9, 0.6], [0, 0.4, 9, 0.6], [5, 0.6, 7.2, 1]]); // R
  glyph([[0, 0, 9, 0.22], [3.4, 0, 5.6, 1]]);                                                // T
  // star
  const cx = x + 4 * u, cy = H / 2, R = (bot - top) * 0.55;
  for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
    const a = Math.atan2(y - cy, xx - cx), r = Math.hypot(xx - cx, y - cy);
    const k = Math.cos(((a + Math.PI / 2) * 5) % (2 * Math.PI) / 2);
    if (r < R * (0.45 + 0.55 * Math.abs(k) ** 6)) { const i = (y * W + xx) * 4; d[i] = d[i + 1] = d[i + 2] = 70; }
  }
  return d;
}

const s = {
  ppm: 3, shades: 1, thresholds: null, brightness: 0, contrast: 0, invert: false, smoothing: 0.3,
  mode: 'fill', fillPattern: 'rings', fillAngle: 23, thinDetails: true,
  base: 'silhouette', baseMargin: 4, lineWidth: 6, curveTolerance: 0.35, minArea: 6,
};
const dw = 300, dh = 70;
const pad = rasterPadding(s);
const iw = dw * s.ppm, ih = dh * s.ppm, W = iw + 2 * pad, H = ih + 2 * pad;
const img = letters(iw, ih);
const data = new Uint8ClampedArray(W * H * 4);
for (let y = 0; y < ih; y++) data.set(img.subarray(y * iw * 4, (y + 1) * iw * 4), ((y + pad) * W + pad) * 4);

for (const baseSolid of [false, true]) {
  const plan = buildPlan({ data: data.slice(), width: W, height: H, ppm: s.ppm, pad }, { ...s, baseSolid });
  const { cover } = coverage(plan, null, s.lineWidth);
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < ink.length; i++) ink[i] = plan.classMap[i] !== 255 ? 1 : 0;
  const sil = fillHoles(close(ink, W, H, s.lineWidth * s.ppm), W, H);
  let n = 0, miss = 0;
  for (let i = 0; i < sil.length; i++) if (sil[i]) { n++; if (!cover[i]) miss++; }
  const pours = plan.groups.reduce((a, g) => a + g.lines.length + g.fills.length + g.base.length, 0);
  console.log(baseSolid ? 'solid  ' : 'gaps   ', `voids inside outline ${(100 * miss / n).toFixed(2)}%`, `paths ${pours}`, `base paths ${plan.groups[0].base.length}`);
}

if (process.argv[2] === 'png') {
  const { writeFileSync } = await import('node:fs');
  const plan = buildPlan({ data: data.slice(), width: W, height: H, ppm: s.ppm, pad }, { ...s, baseSolid: true });
  const { cover } = coverage(plan, null, s.lineWidth);
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < ink.length; i++) ink[i] = plan.classMap[i] !== 255 ? 1 : 0;
  const sil = fillHoles(close(ink, W, H, s.lineWidth * s.ppm), W, H);
  const out = Buffer.alloc(W * H);
  for (let i = 0; i < out.length; i++) out[i] = !sil[i] ? (cover[i] ? 200 : 255) : cover[i] ? 128 : 0;
  writeFileSync('/tmp/claude-0/voids.pgm', Buffer.concat([Buffer.from(`P5 ${W} ${H} 255\n`), out]));
}
