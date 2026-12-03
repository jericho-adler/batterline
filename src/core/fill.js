// Toolpaths that cover a region with batter.
//
// Rings: concentric offsets one line-width apart, starting half a width in
// from the edge so the batter lands on the outline. Each ring links to the
// next one inward when the hop stays inside the region, so a whole region
// usually pours as one continuous path instead of a pump start per ring.
//
// Zigzag: an outline ring, then hatch lines at an angle joined end to end.

import { offsetExPoly, pointInExPoly, nearestOnLoop, openLoopAt, dist } from './geom.js';

function ringsOf(exs, level, rings) {
  for (const ex of exs) {
    rings.push({ pts: ex.outer, level });
    for (const h of ex.holes) rings.push({ pts: h, level });
  }
}

function firstOffset(region, lw) {
  for (const d of [lw / 2, lw / 4]) {
    const r = offsetExPoly(region, -d);
    if (r.length) return { d, exs: r };
  }
  return { d: 0, exs: [region] };
}

function hopInside(a, b, region) {
  for (const t of [0.25, 0.5, 0.75]) {
    const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (pointInExPoly(p, region) === 0) return false;
  }
  return true;
}

export function concentricFill(region, lw, { link = true, spacing = lw } = {}) {
  const rings = [];
  const { d: d0, exs } = firstOffset(region, lw);
  ringsOf(exs, 0, rings);
  if (d0 === lw / 2) {
    let level = 1, d = d0 + spacing;
    for (; level < 500; level++, d += spacing) {
      const r = offsetExPoly(region, -d);
      if (!r.length) break;
      ringsOf(r, level, rings);
    }
    // Half step: covers the strip down the middle the last full ring leaves.
    const half = offsetExPoly(region, -(d - spacing / 2));
    if (half.length) ringsOf(half, level, rings);
  }

  const used = new Array(rings.length).fill(false);
  const chains = [];
  let cursor = null;
  const linkMax = spacing * 1.6;
  for (;;) {
    let pick = -1;
    for (let i = 0; i < rings.length; i++) {
      if (used[i]) continue;
      if (pick < 0 || rings[i].level < rings[pick].level) pick = i;
      else if (cursor && rings[i].level === rings[pick].level &&
        nearestOnLoop(rings[i].pts, cursor).d < nearestOnLoop(rings[pick].pts, cursor).d) pick = i;
    }
    if (pick < 0) break;
    used[pick] = true;
    const r0 = rings[pick];
    const s0 = cursor ? nearestOnLoop(r0.pts, cursor) : { seg: 0, point: r0.pts[0] };
    const chain = openLoopAt(r0.pts, s0.seg, s0.point);
    let level = r0.level;
    while (link) {
      const end = chain[chain.length - 1];
      let best = null;
      for (let j = 0; j < rings.length; j++) {
        if (used[j] || rings[j].level !== level + 1) continue;
        const n = nearestOnLoop(rings[j].pts, end);
        if (n.d <= linkMax && (!best || n.d < best.n.d)) best = { j, n };
      }
      if (!best || !hopInside(end, best.n.point, region)) break;
      used[best.j] = true;
      const nxt = openLoopAt(rings[best.j].pts, best.n.seg, best.n.point);
      for (const p of nxt) if (dist(p, chain[chain.length - 1]) > 1e-6) chain.push(p);
      level++;
    }
    chains.push(chain);
    cursor = chain[chain.length - 1];
  }
  return chains;
}

/** Hatch lines over a region at `angle` degrees, `spacing` apart, joined into zigzags. */
export function hatch(region, spacing, angle) {
  const a = (angle * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const rot = ([x, y]) => [x * ca + y * sa, -x * sa + y * ca];
  const unrot = ([x, y]) => [x * ca - y * sa, x * sa + y * ca];
  const loops = [region.outer, ...region.holes].map((l) => l.map(rot));
  const rr = { outer: loops[0], holes: loops.slice(1) };
  let y0 = Infinity, y1 = -Infinity;
  for (const p of loops[0]) { if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }

  const lines = [];
  for (let y = y0 + spacing / 2, li = 0; y < y1; y += spacing, li++) {
    const xs = [];
    for (const l of loops) {
      for (let i = 0; i < l.length; i++) {
        const p = l[i], q = l[(i + 1) % l.length];
        if ((p[1] <= y && q[1] > y) || (q[1] <= y && p[1] > y)) {
          xs.push(p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
        }
      }
    }
    xs.sort((m, n) => m - n);
    const segs = [];
    for (let k = 0; k + 1 < xs.length; k += 2) if (xs[k + 1] - xs[k] > 1e-3) segs.push({ x0: xs[k], x1: xs[k + 1], y, used: false });
    lines.push(segs);
  }

  const overlap = (s, t) => Math.min(s.x1, t.x1) - Math.max(s.x0, t.x0);
  const strips = [];
  for (let li = 0; li < lines.length; li++) {
    for (const seg of lines[li]) {
      if (seg.used) continue;
      seg.used = true;
      const strip = [seg];
      let cur = seg, l = li;
      while (l + 1 < lines.length) {
        const cand = lines[l + 1].filter((t) => !t.used && overlap(cur, t) > 0);
        if (cand.length !== 1) break;
        const back = lines[l].filter((t) => overlap(t, cand[0]) > 0);
        if (back.length !== 1) break;
        strip.push(cand[0]);
        cand[0].used = true;
        cur = cand[0];
        l++;
      }
      strips.push(strip);
    }
  }

  const chains = [];
  for (const strip of strips) {
    let chain = [];
    strip.forEach((s, k) => {
      const fwd = k % 2 === 0;
      const a = fwd ? [s.x0, s.y] : [s.x1, s.y];
      const b = fwd ? [s.x1, s.y] : [s.x0, s.y];
      if (chain.length) {
        const end = chain[chain.length - 1];
        const mid = [(end[0] + a[0]) / 2, (end[1] + a[1]) / 2];
        if (pointInExPoly(mid, rr) === 0) { chains.push(chain); chain = []; }
      }
      chain.push(a, b);
    });
    if (chain.length) chains.push(chain);
  }
  return chains.map((c) => c.map(unrot));
}

// Outline ring, then hatch lines `spacing` apart inside it (default one line
// width; wider lets the batter spread into the gaps between lines).
export function zigzagFill(region, lw, angle, { spacing = lw } = {}) {
  const chains = [];
  const { d: d0, exs } = firstOffset(region, lw);
  for (const ex of exs) {
    for (const loop of [ex.outer, ...ex.holes]) chains.push(openLoopAt(loop, 0, loop[0]));
  }
  if (d0 === lw / 2) {
    for (const inner of offsetExPoly(region, -(d0 + lw / 2))) chains.push(...hatch(inner, spacing, angle));
  }
  return chains;
}
