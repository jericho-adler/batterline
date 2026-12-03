// Core pipeline checks in plain Node: node test/core.test.mjs
// Draws a small test picture procedurally, runs it through tracing, ordering,
// GCode and the simulator, and asserts the things the bot depends on.

import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
globalThis.self = globalThis;
await import('../src/vendor/clipper.js');
const { buildPlan, rasterPadding } = await import('../src/core/plan.js');
const { placeGroups, orderForPour, layoutCopies } = await import('../src/core/order.js');
const { toGcode, makeMapper, DEFAULT_MACHINE } = await import('../src/core/gcode.js');
const { simulate } = await import('../src/core/sim.js');
const { traceContours } = await import('../src/core/contours.js');
const { centerlines } = await import('../src/core/skeleton.js');
const { loopsToExPolys, exPolyArea } = await import('../src/core/geom.js');

let failures = 0;
const test = (name, fn) => {
  try { fn(); console.log('ok   ', name); }
  catch (e) { failures++; console.log('FAIL ', name, '\n     ', e.message); }
};

// --- contours: a square with a hole -------------------------------------
test('marching squares finds outer + hole with correct area', () => {
  const w = 40, h = 40, m = new Uint8Array(w * h);
  for (let y = 5; y < 35; y++) for (let x = 5; x < 35; x++) m[y * w + x] = 1;
  for (let y = 15; y < 25; y++) for (let x = 15; x < 25; x++) m[y * w + x] = 0;
  const loops = traceContours(m, w, h);
  assert.equal(loops.length, 2);
  const ex = loopsToExPolys(loops);
  assert.equal(ex.length, 1);
  assert.equal(ex[0].holes.length, 1);
  const a = exPolyArea(ex[0]);
  // Marching squares cuts each corner by half a pixel: 900-100 minus 8 * 0.125
  assert.ok(Math.abs(a - 800) < 3, `area ${a}`);
});

test('skeleton of a thick L is one or two clean chains', () => {
  const w = 60, h = 60, m = new Uint8Array(w * h);
  for (let y = 10; y < 50; y++) for (let x = 10; x < 15; x++) m[y * w + x] = 1;
  for (let y = 45; y < 50; y++) for (let x = 10; x < 50; x++) m[y * w + x] = 1;
  const c = centerlines(m, w, h, { spur: 4, minLength: 3 });
  assert.ok(c.length >= 1 && c.length <= 3, `chains: ${c.length}`);
  const total = c.reduce((a, p) => a + p.length, 0);
  assert.ok(total > 60 && total < 100, `pixels on skeleton: ${total}`);
});

// --- a synthetic "bear" ------------------------------------------------------
function drawBear(W, H) {
  const d = new Uint8ClampedArray(W * H * 4).fill(255);
  const put = (x, y, v) => { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; };
  const disc = (cx, cy, rx, ry, v) => {
    for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(H, cy + ry); y++)
      for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(W, cx + rx); x++)
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) put(x, y, v);
  };
  const ring = (cx, cy, r, t, v) => {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const dd = Math.hypot(x - cx, y - cy);
      if (Math.abs(dd - r) <= t / 2) put(x, y, v);
    }
  };
  const stroke = (pts, t, v) => {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      for (let k = 1; k < pts.length; k++) {
        const [ax, ay] = pts[k - 1], [bx, by] = pts[k];
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        let tt = ((x - ax) * dx + (y - ay) * dy) / L2; tt = Math.max(0, Math.min(1, tt));
        if (Math.hypot(ax + dx * tt - x, ay + dy * tt - y) <= t / 2) { put(x, y, v); break; }
      }
    }
  };
  const s = W / 400;
  disc(95 * s, 95 * s, 60 * s, 60 * s, 130); disc(305 * s, 95 * s, 60 * s, 60 * s, 130);
  disc(95 * s, 95 * s, 30 * s, 30 * s, 200); disc(305 * s, 95 * s, 30 * s, 30 * s, 200);
  disc(200 * s, 200 * s, 140 * s, 140 * s, 130);
  ring(200 * s, 200 * s, 140 * s, 10 * s, 30);
  disc(200 * s, 250 * s, 70 * s, 52 * s, 200);
  disc(150 * s, 175 * s, 16 * s, 16 * s, 30); disc(250 * s, 175 * s, 16 * s, 16 * s, 30);
  disc(200 * s, 228 * s, 24 * s, 17 * s, 30);
  const smile = []; for (let k = 0; k <= 20; k++) { const t = k / 20; smile.push([(168 + 64 * t) * s, (268 + 26 * 4 * t * (1 - t) * 0.5) * s]); }
  stroke(smile, 7 * s, 30);
  return d;
}

const settings = {
  ppm: 4, shades: 3, thresholds: null, brightness: 0, contrast: 0, invert: false, smoothing: 0.3,
  mode: 'fill', fillPattern: 'rings', fillAngle: 23, thinDetails: true,
  base: 'silhouette', baseMargin: 4, lineWidth: 6, curveTolerance: 0.35, minArea: 6,
};
const designW = 150; // mm
const designH = designW * (360 / 400);
const pad = rasterPadding(settings);
const iw = Math.round(designW * settings.ppm), ih = Math.round(designH * settings.ppm);
const W = iw + 2 * pad, H = ih + 2 * pad;
const img = drawBear(iw, ih);
const data = new Uint8ClampedArray(W * H * 4);
for (let y = 0; y < ih; y++) data.set(img.subarray(y * iw * 4, (y + 1) * iw * 4), ((y + pad) * W + pad) * 4);

const t0 = Date.now();
const plan = buildPlan({ data, width: W, height: H, ppm: settings.ppm, pad }, settings);
console.log('      plan in', Date.now() - t0, 'ms', plan.timings, 'thresholds', plan.thresholds);

test('auto thresholds split the three tones', () => {
  const [a, b, c] = plan.thresholds;
  assert.ok(a > 30 && a < 130, `dark/medium cut ${a}`);
  assert.ok(b > 130 && b < 200, `medium/light cut ${b}`);
  assert.ok(c > 200 && c < 255, `light/background cut ${c}`);
});

test('every shade got paths', () => {
  const by = Object.fromEntries(plan.groups.map((g) => [g.shade, g.lines.length + g.fills.length + g.base.length]));
  assert.ok(by[3] > 0 && by[2] > 0 && by[1] > 0, JSON.stringify(by));
  assert.ok(plan.groups[0].base.length > 0, 'base pancake present');
  assert.ok(plan.groups[3].lines.length > 0, 'thin dark outline/smile became centerlines');
});

const area = DEFAULT_MACHINE.area;
const off = [[(area.w - designW) / 2, (area.h - designH) / 2]];
const placed = placeGroups(plan.groups, off);
const ordered = orderForPour(placed, { joinDist: 2.5, start: [-42, 0] });

test('pour order is darkest first', () => {
  assert.deepEqual(ordered.map((g) => g.shade), [3, 2, 1, 0]);
});

const opts = {
  speed: 70, startWait: 350, endWait: 250, preShutoff: 15, shadeChangeWait: 15, mirror: true,
  useColorSpeed: false, colorSpeeds: [100, 80, 80, 50], lineWidth: 6, date: 'test',
};
const g = toGcode(ordered, opts);

test('gcode header matches PancakePainter', () => {
  const L = g.text.split('\n');
  const i = L.findIndex((l) => l.startsWith('W1'));
  assert.deepEqual(L.slice(i, i + 8), [
    'W1 X42 Y210 L485 T0 ;Define Workspace of this file',
    'G21 ;Set units to MM',
    'G1 F4620 ;Set Speed',
    'M107 ;Pump off',
    'G4 P1000 ;Pause for 1000 milliseconds',
    'M84 ;Motors off',
    'G00 X1 Y1 ;Help homing',
    'G28 X0 Y0 ;Home All Axis',
  ]);
});

test('pump on/off balance and coordinates in range', () => {
  const on = (g.text.match(/^M106/gm) || []).length;
  const offs = (g.text.match(/^M107/gm) || []).length;
  assert.equal(on, g.paths);
  assert.equal(offs, on + 1); // +1 for the header's safety M107
  for (const m of g.text.matchAll(/^G00 X([-\d.]+) Y([-\d.]+)$/gm)) {
    const x = +m[1], y = +m[2];
    assert.ok((x >= 42 && x <= 485) || (x === 1 && y === 1), `x ${x}`);
    assert.ok(y >= 0 && y <= 210, `y ${y}`);
  }
  assert.equal(g.clamped, 0);
  assert.equal((g.text.match(/^M142/gm) || []).length, 3);
});

test('mirror maps editor-left to bot X42, unmirrored to X485', () => {
  const a = makeMapper(DEFAULT_MACHINE, true).toBot([0, 0]);
  const b = makeMapper(DEFAULT_MACHINE, false).toBot([0, 0]);
  assert.deepEqual([a.x, b.x], [42, 485]);
  const m = makeMapper(DEFAULT_MACHINE, true);
  const back = m.fromBot(m.toBot([100, 50]).x, m.toBot([100, 50]).y);
  assert.ok(Math.abs(back[0] - 100) < 1e-6 && Math.abs(back[1] - 50) < 1e-6);
});

test('pre-shutoff lands 15 mm before the path end', () => {
  const path = [[0, 0], [100, 0]];
  const out = toGcode([{ shade: 3, paths: [path] }], opts).text.split('\n');
  const k = out.findIndex((l) => l.startsWith(';Nearing path end'));
  assert.equal(out[k + 1], 'G00 X127 Y0'); // 42 + 85
  assert.equal(out[k + 2], 'M107 ;Pump off');
  assert.equal(out[k + 3], 'G00 X142 Y0');
  assert.equal(out[k + 4], 'G4 P250 ;Pause for 250 milliseconds');
});

test('short path shuts off right after flow starts', () => {
  const out = toGcode([{ shade: 3, paths: [[[0, 0], [10, 0]]] }], opts).text;
  assert.match(out, /M106 ;Pump on\nG4 P350 ;Pause for 350 milliseconds\n;Very short path, early shutoff without move\nM107 ;Pump off\nG00 X52 Y0\nG4 P250/);
});

const m = makeMapper(DEFAULT_MACHINE, true);
const sim = simulate(g.text, { fromBot: m.fromBot, startFeed: 4620 });
test('simulator replays the file', () => {
  assert.equal(sim.pours, g.paths);
  assert.equal(sim.changes, 3);
  assert.ok(sim.total > 60 && sim.total < 3600, `total ${sim.total}s`);
  assert.ok(sim.pourLen > 1000, `batter line ${sim.pourLen}mm`);
});
console.log(`      ${g.paths} pours, ${Math.round(sim.total)} s, ${(sim.pourLen / 1000).toFixed(1)} m of batter, ${(sim.travelLen / 1000).toFixed(1)} m travel`);

test('copies layout fits the area', () => {
  const L = layoutCopies(4, area, designH / designW, 8);
  assert.equal(L.centers.length, 4);
  assert.ok(L.maxW * (designH / designW) <= area.h / L.rows);
});

test('small round dots (eyes, full stops) pour as dots, not dropped', () => {
  // three 4 mm discs on white, 4 px/mm: narrower than a 6 mm batter line
  const ppm = 4, dw = 60, dh = 20, s2 = { ...settings, ppm, shades: 1, base: 'none' };
  const pd = rasterPadding(s2), iw = dw * ppm, ih = dh * ppm, W2 = iw + 2 * pd, H2 = ih + 2 * pd;
  const d2 = new Uint8ClampedArray(W2 * H2 * 4);
  const centers = [[10, 10], [30, 10], [50, 10]];
  for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) {
    const i = ((y + pd) * W2 + x + pd) * 4;
    const ink = centers.some(([cx, cy]) => Math.hypot(x / ppm - cx, y / ppm - cy) <= 2);
    d2[i] = d2[i + 1] = d2[i + 2] = ink ? 30 : 255; d2[i + 3] = 255;
  }
  for (const mode of ['fill', 'lines']) {
    const p2 = buildPlan({ data: d2, width: W2, height: H2, ppm, pad: pd }, { ...s2, mode });
    const pts = p2.groups[3].lines.concat(p2.groups[3].fills).flat();
    for (const [cx, cy] of centers) {
      assert.ok(pts.some(([x, y]) => Math.hypot(x - cx, y - cy) < 2), `${mode}: dot at ${cx},${cy} missing`);
    }
  }
});

test('anti-aliased edges fold back into their shape instead of becoming shades', () => {
  // black ring with a 2 px grey soft edge on a transparent background, traced with 3 shades
  const ppm = 4, dw = 80, dh = 80, s3 = { ...settings, ppm, shades: 3, base: 'none', smoothing: 0.3 };
  const pd = rasterPadding(s3), iw = dw * ppm, ih = dh * ppm, W3 = iw + 2 * pd, H3 = ih + 2 * pd;
  const d3 = new Uint8ClampedArray(W3 * H3 * 4);
  for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) {
    const r = Math.hypot(x / ppm - 40, y / ppm - 40);
    const edge = Math.min(Math.abs(r - 25), Math.abs(r - 35)); // ring from r=25 to r=35 mm
    if (r < 25 - 0.5 || r > 35 + 0.5) continue;
    const i = ((y + pd) * W3 + x + pd) * 4;
    const v = edge < 0.5 ? 110 + edge * 100 : 0; // soft grey rim, black body
    d3[i] = d3[i + 1] = d3[i + 2] = v; d3[i + 3] = 255;
  }
  const p3 = buildPlan({ data: d3, width: W3, height: H3, ppm, pad: pd }, s3);
  const tot = p3.classPixels.reduce((a, b) => a + b, 0);
  assert.ok(p3.classPixels[0] / tot > 0.99, `dark share ${(p3.classPixels[0] / tot).toFixed(3)}, classes ${p3.classPixels}`);
  assert.ok(p3.warnings.some((w) => w.startsWith('Only 1 of the 3 shades')), 'suggests 1 shade');
});

test('a thin line in its own lighter tone survives the soft-edge cleanup', () => {
  // two thick black bars crossed by a 1.2 mm grey hairline, transparent background, 3 shades
  const ppm = 4, dw = 100, dh = 60, s4 = { ...settings, ppm, shades: 3, base: 'none', smoothing: 0 };
  const pd = rasterPadding(s4), iw = dw * ppm, ih = dh * ppm, W4 = iw + 2 * pd, H4 = ih + 2 * pd;
  const d4 = new Uint8ClampedArray(W4 * H4 * 4);
  const put = (x, y, v) => { const i = ((y + pd) * W4 + x + pd) * 4; d4[i] = d4[i + 1] = d4[i + 2] = v; d4[i + 3] = 255; };
  for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) {
    const X = x / ppm, Y = y / ppm;
    if ((X > 30 && X < 40) || (X > 60 && X < 70)) put(x, y, 0);          // bars
    else if (Math.abs(Y - 30) < 0.6) put(x, y, 150);                      // grey hairline
  }
  const p4 = buildPlan({ data: d4, width: W4, height: H4, ppm, pad: pd }, s4);
  const paths = p4.groups.flatMap((g) => [...g.lines, ...g.fills]);
  const spans = (path, X) => path.some((a, i) => i > 0 &&
    Math.min(a[0], path[i - 1][0]) <= X && Math.max(a[0], path[i - 1][0]) >= X &&
    Math.abs((a[1] + path[i - 1][1]) / 2 - 30) < 2);
  for (const X of [10, 50, 90]) assert.ok(paths.some((p) => spans(p, X)), `hairline missing at x=${X}`);
});

test('heavy smoothing never erases a hairline, on white or transparent', () => {
  // a 2 mm black ring and crossbar, 1 and 3 shades, smoothing 2 mm
  const ppm = 4, dw = 120, dh = 120;
  for (const white of [true, false]) for (const shades of [1, 3]) {
    const s5 = { ...settings, ppm, shades, base: 'none', smoothing: 2 };
    const pd = rasterPadding(s5), iw = dw * ppm, ih = dh * ppm, W5 = iw + 2 * pd, H5 = ih + 2 * pd;
    const d5 = new Uint8ClampedArray(W5 * H5 * 4);
    for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) {
      const X = x / ppm, Y = y / ppm, r = Math.hypot(X - 60, Y - 60);
      const ink = Math.abs(r - 45) < 1 || (Math.abs(Y - 60) < 1 && r < 45);
      if (!ink && !white) continue;
      const i = ((y + pd) * W5 + x + pd) * 4;
      d5[i] = d5[i + 1] = d5[i + 2] = ink ? 0 : 255; d5[i + 3] = 255;
    }
    const p5 = buildPlan({ data: d5, width: W5, height: H5, ppm, pad: pd }, s5);
    const paths = p5.groups.flatMap((g) => [...g.lines, ...g.fills]);
    const hit = (X, Y) => paths.some((p) => p.some((a, i) => {
      const b = p[Math.max(0, i - 1)], dx = a[0] - b[0], dy = a[1] - b[1], L2 = dx * dx + dy * dy;
      let t = L2 ? ((X - b[0]) * dx + (Y - b[1]) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
      return Math.hypot(b[0] + dx * t - X, b[1] + dy * t - Y) < 2.5;
    }));
    for (const [X, Y] of [[30, 60], [90, 60], [60, 15], [60, 105], [28, 28]]) {
      if (Math.abs(Math.hypot(X - 60, Y - 60) - 45) > 3 && Y !== 60) continue;
      assert.ok(hit(X, Y), `${white ? 'white' : 'transparent'} ${shades} shades: line missing at ${X},${Y}`);
    }
    // every line pours dark
    assert.ok(p5.groups.slice(0, 3).every((g) => !g.lines.length && !g.fills.length), 'all lines in the dark shade');
  }
});

const { routeChains, routeNetwork } = await import('../src/core/route.js');
const { polylineLength } = await import('../src/core/geom.js');
test('a lattice routes into a few continuous pours, not one per piece', () => {
  // 5 x 5 grid of 10 mm squares: 60 unit pieces, 16 odd vertices on the border
  const pieces = [];
  for (let i = 0; i <= 5; i++) for (let j = 0; j < 5; j++) {
    pieces.push([[i * 10, j * 10], [i * 10, j * 10 + 10]]);
    pieces.push([[j * 10, i * 10], [j * 10 + 10, i * 10]]);
  }
  const trails = routeChains(pieces, { snap: 0.5, dupMax: 0 });
  const covered = trails.reduce((a, t) => a + t.length - 1, 0);
  assert.equal(covered, 60, 'every piece poured once');
  assert.ok(trails.length <= 8, `no doubling: ${trails.length} pours (16 odd vertices -> 8)`);
  const doubled = routeChains(pieces, { snap: 0.5, dupMax: 10 });
  assert.ok(doubled.length <= 2, `re-pouring short stretches: ${doubled.length} pours`);
});

test('pieces join across short hops only where the hop stays on batter', () => {
  // two strokes along y = 0 with a 4 mm gap; a small ring sitting 3 mm below them
  const a = { pts: [[0, 0], [20, 0]], kind: 'line' };
  const b = { pts: [[24, 0], [44, 0]], kind: 'line' };
  const ring = { pts: [[8, 3], [12, 3], [12, 7], [8, 7], [8, 3]], kind: 'fill' };
  const solid = () => true; // all ink
  const joined = routeNetwork([a, b, ring], { snap: 0.5, dupMax: 0, hopMax: 6, inside: solid, step: 0.25 });
  assert.equal(joined.length, 1, `one pour over ink: got ${joined.length}`);
  const len = polylineLength(joined[0].pts);
  assert.ok(len < 40 + 16 + 4 + 2 * 3 + 0.5, `nothing poured twice beyond the hops: ${len.toFixed(1)} mm`);
  // ink only on the strokes themselves (a 1 mm band): no hop may cross the gap or reach the ring
  const band = (x, y) => Math.abs(y) <= 0.5 && (x <= 20.2 || x >= 23.8);
  const apart = routeNetwork([a, b, ring], { snap: 0.5, dupMax: 0, hopMax: 6, inside: band, step: 0.25 });
  assert.equal(apart.length, 3, `hops refused off the batter: got ${apart.length}`);
  assert.equal(routeNetwork([ring], {}).length, 1);
});

// SVG of the toolpaths for eyeballing.
mkdirSync('test/out', { recursive: true });
const col = ['#e7c27d', '#c98a3c', '#94541f', '#4a2810'];
let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -5 ${area.w + 10} ${area.h + 10}" width="${(area.w + 10) * 3}" height="${(area.h + 10) * 3}"><rect x="-5" y="-5" width="100%" height="100%" fill="#222"/>`;
for (const gr of [...ordered].reverse()) {
  for (const p of gr.paths) svg += `<polyline fill="none" stroke="${col[gr.shade]}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.9" points="${p.map((q) => q.join(',')).join(' ')}"/>`;
}
for (const gr of ordered) for (const p of gr.paths) svg += `<polyline fill="none" stroke="#3cf" stroke-width="0.4" points="${p.map((q) => q.join(',')).join(' ')}"/><circle cx="${p[0][0]}" cy="${p[0][1]}" r="0.9" fill="#f33"/>`;
svg += '</svg>';
writeFileSync('test/out/bear.svg', svg);
writeFileSync('test/out/bear.gcode', g.text);

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
