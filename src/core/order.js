// Placement on the griddle, copies, and pour order.
//
// Pour order follows PancakePainter: darkest shade first (it cooks longest),
// and within a shade, lines before fills. The base pancake goes last.
// Within each phase the next path is the nearest unpoured one, and paths
// whose ends nearly touch are merged so the pump stays on across the gap.

import { dist } from './geom.js';

const GRIDS = {
  1: [[1, 1]],
  2: [[2, 1], [1, 2]],
  3: [[3, 1], [1, 3]],
  4: [[2, 2], [4, 1], [1, 4]],
  6: [[3, 2], [2, 3]],
  8: [[4, 2], [2, 4]],
};

/**
 * Lay out `n` copies of a design with aspect `ar` (height / width) in the
 * printable area. Picks the grid that allows the widest design, then packs
 * the copies `gap` mm apart around the centre of the area. Pass `designW` to
 * get centres for that width (otherwise the widest that fits).
 */
export function layoutCopies(n, area, ar, gap, designW) {
  let best = null;
  for (const [cols, rows] of GRIDS[n] || GRIDS[1]) {
    const maxW = Math.max(10, Math.min((area.w - gap * (cols - 1)) / cols, (area.h - gap * (rows - 1)) / rows / ar));
    if (!best || maxW > best.maxW) best = { cols, rows, maxW };
  }
  const w = Math.min(designW || best.maxW, best.maxW), h = w * ar;
  const totW = best.cols * w + (best.cols - 1) * gap, totH = best.rows * h + (best.rows - 1) * gap;
  const x0 = (area.w - totW) / 2 + w / 2, y0 = (area.h - totH) / 2 + h / 2;
  const centers = [];
  for (let r = 0; r < best.rows; r++) for (let c = 0; c < best.cols; c++) {
    if (centers.length < n) centers.push([x0 + c * (w + gap), y0 + r * (h + gap)]);
  }
  return { ...best, centers };
}

const transform = (paths, dx, dy, sx, sy) => paths.map((p) => p.map(([x, y]) => [x * sx + dx, y * sy + dy]));

/**
 * Copy the design-local groups to each placement (top-left offsets in mm).
 * `scale` stretches the traced paths, used to preview a resize before the
 * re-trace at the new size comes back.
 */
export function placeGroups(groups, offsets, scale = [1, 1]) {
  const [sx, sy] = scale;
  return groups.map((g) => {
    const out = { shade: g.shade, lines: [], fills: [], base: [] };
    for (const [dx, dy] of offsets) {
      out.lines.push(...transform(g.lines, dx, dy, sx, sy));
      out.fills.push(...transform(g.fills, dx, dy, sx, sy));
      out.base.push(...transform(g.base, dx, dy, sx, sy));
    }
    return out;
  });
}

function orderPhase(paths, cursor, { reversible, joinDist }) {
  const left = paths.filter((p) => p.length).map((p) => p.slice());
  const out = [];
  while (left.length) {
    let bi = 0, bd = Infinity, rev = false;
    for (let i = 0; i < left.length; i++) {
      const p = left[i];
      const d0 = dist(cursor, p[0]);
      if (d0 < bd) { bd = d0; bi = i; rev = false; }
      if (reversible) {
        const d1 = dist(cursor, p[p.length - 1]);
        if (d1 < bd) { bd = d1; bi = i; rev = true; }
      }
    }
    const p = left.splice(bi, 1)[0];
    if (rev) p.reverse();
    const last = out[out.length - 1];
    if (last && bd <= joinDist) {
      for (const q of p) if (dist(q, last[last.length - 1]) > 1e-6) last.push(q);
    } else {
      out.push(p);
    }
    cursor = p[p.length - 1];
  }
  return { out, cursor };
}

/** Returns [{shade, paths}] darkest first, empty shades dropped. */
export function orderForPour(groups, { joinDist = 2.5, start = [0, 0] } = {}) {
  let cursor = start;
  const result = [];
  for (const shade of [3, 2, 1, 0]) {
    const g = groups.find((x) => x.shade === shade);
    if (!g) continue;
    const paths = [];
    for (const [phase, reversible] of [['lines', true], ['fills', false], ['base', false]]) {
      const r = orderPhase(g[phase], cursor, { reversible, joinDist: phase === 'lines' ? joinDist : Math.min(joinDist, 1) });
      paths.push(...r.out);
      cursor = r.cursor;
    }
    if (paths.length) result.push({ shade, paths });
    cursor = start; // the bot homes between shades
  }
  return result;
}

/** Count points that fall outside the printable area. */
export function outOfBounds(ordered, area) {
  let n = 0;
  for (const g of ordered) for (const p of g.paths) for (const [x, y] of p) {
    if (x < -0.01 || y < -0.01 || x > area.w + 0.01 || y > area.h + 0.01) n++;
  }
  return n;
}
