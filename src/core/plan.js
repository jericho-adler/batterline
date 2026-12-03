// The tracing pipeline: design raster in, batter paths out.
//
//   pixels -> tone -> shade classes -> per shade:
//       thick areas -> outlines -> polygons -> ring/zigzag fill
//       thin details -> skeleton -> centerlines
//   all ink -> silhouette -> optional base pancake
//
// Everything returned is in design-local millimetres (0,0 = top-left of the
// placed image). Placement, copies and ordering happen in order.js so the
// design can be moved without re-tracing.

import {
  lumaFromRGBA, blur, histogram, autoThresholds, classify, maskOf, count,
  open, dilate, close, fillHoles, distanceTo, not, components, absorbEdgeBands,
} from './raster.js';
import { traceContours } from './contours.js';
import { centerlines } from './skeleton.js';
import {
  loopsToExPolys, exPolyArea, rdpClosed, rdp, chaikinClosed, chaikinOpen, polylineLength, circlePoly,
} from './geom.js';
import { concentricFill, zigzagFill } from './fill.js';
import { routeChains, routeNetwork } from './route.js';

/** Which bot shade (0 light … 3 dark) each image class gets. Class 0 is the darkest. */
export const SHADE_MAP = { 1: [3], 2: [3, 1], 3: [3, 2, 1], 4: [3, 2, 1, 0] };

export function rasterPadding(s) {
  const margin = s.base === 'none' ? 0 : s.base === 'fill' ? 0 : s.baseMargin;
  const reach = Math.max(s.lineWidth, s.base === 'none' ? 0 : margin + s.lineWidth * 1.5);
  return Math.ceil(reach * s.ppm) + 4;
}

export function buildPlan(raster, s) {
  const T = { start: now() };
  const { width: w, height: h, ppm, pad } = raster;
  const data = raster.data instanceof Uint8ClampedArray ? raster.data : new Uint8ClampedArray(raster.data);
  const toMm = (p) => [(p[0] - pad) / ppm, (p[1] - pad) / ppm];
  const tol = s.curveTolerance;
  const lw = s.lineWidth;

  let { luma, solid } = lumaFromRGBA(data, w, h, s);
  const rawLuma = luma;
  if (s.smoothing > 0) {
    // Blur only among the picture's own pixels: transparent areas (and the
    // padding around the picture) mustn't wash thin lines out towards white.
    const num = new Float32Array(luma.length), den = new Float32Array(luma.length);
    for (let i = 0; i < luma.length; i++) if (solid[i]) { num[i] = luma[i]; den[i] = 1; }
    const bn = blur(num, w, h, s.smoothing * ppm), bd = blur(den, w, h, s.smoothing * ppm);
    luma = Float32Array.from(rawLuma);
    for (let i = 0; i < luma.length; i++) if (solid[i] && bd[i] > 1e-3) luma[i] = bn[i] / bd[i];
  }
  const hist = histogram(luma, solid);
  // A picture with its own transparent background doesn't need a tone reserved for "no batter".
  let interior = 0, clear = 0;
  for (let y = pad; y < h - pad; y++) for (let x = pad; x < w - pad; x++) { interior++; if (!solid[y * w + x]) clear++; }
  const transparentBg = interior > 0 && clear / interior > 0.03;
  const thresholds = s.thresholds && s.thresholds.length === s.shades
    ? s.thresholds.slice()
    : autoThresholds(hist, s.shades, { background: !transparentBg });
  const cls = classify(luma, solid, thresholds);
  // Smoothing evens out tones but must never erase a line: anything inked in
  // the original picture that the blur washed past the background cut keeps
  // the shade it had before smoothing.
  if (s.smoothing > 0) {
    const bgCut = thresholds[thresholds.length - 1];
    for (let i = 0; i < cls.length; i++) {
      if (cls[i] !== 255 || !solid[i] || rawLuma[i] >= bgCut) continue;
      for (let k = 0; k < thresholds.length; k++) if (rawLuma[i] < thresholds[k]) { cls[i] = k; break; }
    }
  }
  // Soft (anti-aliased) edges classify as in-between tones; fold them back
  // into the shapes they belong to so they don't pour as rims of their own.
  // A band under ~0.4 line widths can't pour as a shade of its own anyway.
  const edgeR = Math.max(1.5, 0.2 * lw * ppm);
  // Smoothing turns every hard edge into a ramp about four blur radii wide,
  // which splits into thin bands of in-between shades: fold those too.
  const smoothEdgeR = Math.max(edgeR, s.smoothing > 0 ? 2 * s.smoothing * ppm : 0);
  if (s.shades > 1 && s.cleanEdges !== false) absorbEdgeBands(cls, w, h, s.shades, smoothEdgeR);
  // Thin lines pour as one stroke, so smoothing gains them nothing: they take
  // their shade from the picture before smoothing (a black hairline stays dark).
  let lineCls = cls;
  if (s.smoothing > 0) {
    lineCls = classify(rawLuma, solid, thresholds);
    if (s.shades > 1 && s.cleanEdges !== false) absorbEdgeBands(lineCls, w, h, s.shades, edgeR);
  }
  T.classify = now();

  const shadeOf = SHADE_MAP[s.shades];
  const groups = [0, 1, 2, 3].map((shade) => ({ shade, lines: [], fills: [], base: [] }));
  const ink = new Uint8Array(w * h);      // every pixel that gets batter
  const filled = new Uint8Array(w * h);   // pixels covered by fills (not thin lines)
  const classPixels = [];
  const warnings = [];

  // ringSpacing spaces both patterns: rings apart, or zigzag lines apart
  const fillRegion = (ex) =>
    s.fillPattern === 'zigzag'
      ? zigzagFill(ex, lw, s.fillAngle, { spacing: lw * (s.ringSpacing ?? 1) })
      : concentricFill(ex, lw, { link: true, spacing: lw * (s.ringSpacing ?? 0.9) });

  const polysFromMask = (mask) => {
    const loops = traceContours(mask, w, h).map((l) => rdpClosed(chaikinClosed(l.map(toMm), 2), tol));
    return loopsToExPolys(loops).filter((ex) => exPolyArea(ex) >= s.minArea);
  };

  // Rasterise poured lines to find what they leave uncovered. Each counts as
  // lw wide, or as wide as the ring spacing when rings are spaced wider than a
  // line: then the batter is expected to spread into the strip between rings,
  // and the gap pass mustn't go back and pour every strip.
  const stampCoverage = (paths) => {
    const cover = new Uint8Array(w * h);
    const r = (Math.max(lw, lw * (s.ringSpacing ?? 0.9)) / 2) * ppm, r2 = r * r;
    const stamp = (a, b) => {
      const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - r)), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + r));
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - r)), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + r));
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        if (cover[i]) continue;
        let t = L2 ? ((x + 0.5 - a[0]) * dx + (y + 0.5 - a[1]) * dy) / L2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = a[0] + dx * t - x - 0.5, ey = a[1] + dy * t - y - 0.5;
        if (ex * ex + ey * ey <= r2) cover[i] = 1;
      }
    };
    for (const p of paths) {
      const q = p.map(([x, y]) => [x * ppm + pad, y * ppm + pad]);
      if (q.length === 1) stamp(q[0], q[0]);
      for (let i = 1; i < q.length; i++) stamp(q[i - 1], q[i]);
    }
    return cover;
  };

  // Small voids: gaps left between pours are only worth a pour of their own
  // when they're at least minVoid mm². Smaller ones close up as the batter
  // spreads, and filling each one costs a pump start and a trip.
  const minVoidPx = Math.max(0, s.minVoid ?? 0) * ppm * ppm;
  // Keep the pixels of `mask` whose region in `ref` is at least minVoid.
  const keepLargeVoids = (mask, ref = mask) => {
    if (!minVoidPx) return mask;
    const comp = components(ref, w, h);
    const out = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const id = comp.labels[i];
      if (id >= 0 && comp.area[id] >= minVoidPx) out[i] = 1;
    }
    return out;
  };

  // Rest pass: centerlines through any strip the rings missed that is wider
  // than about a quarter of a line (narrower gaps close up as batter spreads),
  // skipping voids smaller than minVoid.
  const restLines = (mask, paths) => {
    const cover = stampCoverage(paths);
    const rest = new Uint8Array(mask.length);
    let n = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i] && !cover[i]) { rest[i] = 1; n++; }
    if (!n) return [];
    const core = keepLargeVoids(open(rest, w, h, Math.max(1, (s.restFactor ?? 0.12) * lw * ppm)), rest);
    if (!count(core)) return [];
    return linesFromMask(core, lw);
  };

  /**
   * Centerlines of a mask, simplified, in mm. Chains shorter than minLen are
   * dropped as noise, except (with `rescue`) when that would erase a whole
   * blob of at least minArea that doesn't touch `avoid`: a small round eye or
   * a full stop skeletonises to a point, and should pour as a dot.
   */
  const linesFromMask = (mask, minLen, { rescue = false, avoid = null } = {}) => {
    const raw = centerlines(mask, w, h, {
      spur: lw * 0.9 * ppm,
      minLength: rescue ? 0 : minLen * ppm,
      dist: distanceTo(not(mask), w, h),
    });
    const out = [];
    // Join the pieces into as few continuous pours as possible.
    const route = (paths) => (s.route === false ? paths : routeChains(paths, { snap: 1.5 / ppm, dupMax: 3 * lw }));
    if (!rescue) {
      for (const c of raw) {
        const mm = rdp(chaikinOpen(c.map(toMm), 2), tol);
        if (polylineLength(mm) >= minLen || mm.length === 1) out.push(mm);
      }
      return route(out);
    }
    const comp = components(mask, w, h, avoid);
    const kept = new Set();
    const shortBest = new Map(); // component -> longest short chain
    for (const c of raw) {
      const mm = rdp(chaikinOpen(c.map(toMm), 2), tol);
      const L = polylineLength(mm);
      const id = comp.labels[Math.floor(c[0][1]) * w + Math.floor(c[0][0])];
      if (L >= minLen) { out.push(mm); kept.add(id); continue; }
      const prev = shortBest.get(id);
      if (!prev || L > prev.L) shortBest.set(id, { mm, L });
    }
    // Blobs whose skeleton was all spurs (a small disc) get no chain at all: give them a dot too.
    const minPx = s.minArea * ppm * ppm;
    for (let id = 0; id < comp.area.length; id++) {
      if (kept.has(id) || comp.area[id] < minPx || comp.touches[id]) continue;
      const best = shortBest.get(id);
      out.push(best && best.L >= 1 ? best.mm : [toMm([comp.sx[id] / comp.area[id] + 0.5, comp.sy[id] / comp.area[id] + 0.5])]);
    }
    return route(out);
  };

  // A single pass lays a line about lw wide that spreads a little. Strokes
  // narrower than ~2 * thinFactor (1.2) line widths pour as one centerline;
  // wider areas get rings. Line art stretches that to ~2 widths.
  const split = s.mode === 'lines' || s.thinDetails;
  // Defaults picked by scoring the teddy, a logo, a gradient and a line
  // drawing across sizes, shade counts and smoothing (test/eval.cjs).
  const thinFactor = s.thinFactor ?? 0.6;
  const r = s.mode === 'lines' ? lw * ppm : thinFactor * lw * ppm;
  const smoothR = s.smoothing > 0 ? s.smoothing * ppm : 0;
  const thinMode = s.thinMode || 'perClassRaw'; // 'perClass' = old behaviour, for comparison
  const masks = [], thicks = [];
  const thickAll = new Uint8Array(w * h);
  for (let k = 0; k < s.shades; k++) {
    const mask = maskOf(cls, k);
    const n = count(mask);
    classPixels.push(n);
    if (!n) { masks.push(null); thicks.push(null); continue; }
    for (let i = 0; i < mask.length; i++) ink[i] |= mask[i];
    const thick = split ? open(mask, w, h, r) : mask;
    for (let i = 0; i < thick.length; i++) thickAll[i] |= thick[i];
    masks.push(mask);
    thicks.push(thick);
  }

  const thinPaths = [];
  const minLen = s.mode === 'lines' ? lw * 0.5 : lw * 0.75;
  if (split) {
    // Shade by shade. With 'perClassRaw', thin details come from the picture
    // before smoothing, so a hairline that smoothing washed between two shades
    // is still one continuous line in its own shade. Raw pixels that smoothing
    // folded into another shade's filled area are left to that fill.
    const useRaw = thinMode === 'perClassRaw' && lineCls !== cls;
    for (let k = 0; k < s.shades; k++) {
      const src = useRaw ? maskOf(lineCls, k) : masks[k];
      if (!src || !count(src)) continue;
      const own = thicks[k] || new Uint8Array(w * h);
      const near = dilate(own, w, h, 1.5 + (useRaw ? smoothR : 0));
      // How raw thin details inside another shade's fill are treated:
      //   'drop'  : always left to that fill (treats them as noise)
      //   'keep'  : always poured
      //   'small' : poured unless they're specks/short bits (< 2 line widths)
      const insideOthers = s.insideOthers || 'small';
      let nearOthers = null;
      if (useRaw && insideOthers !== 'keep') {
        const others = new Uint8Array(w * h);
        for (let i = 0; i < others.length; i++) others[i] = thickAll[i] && !own[i] ? 1 : 0;
        nearOthers = smoothR > 0 ? dilate(others, w, h, smoothR) : others;
        if (insideOthers === 'drop') for (let i = 0; i < near.length; i++) near[i] |= nearOthers[i];
      }
      const thin = new Uint8Array(w * h);
      let tn = 0;
      for (let i = 0; i < thin.length; i++) { thin[i] = src[i] && !near[i] ? 1 : 0; tn += thin[i]; }
      if (!tn) continue;
      const avoid = count(own) ? dilate(own, w, h, 2.5) : null;
      for (const mm of linesFromMask(thin, minLen, { rescue: true, avoid })) {
        if (nearOthers && s.insideOthers !== 'drop' && polylineLength(mm) < 2 * lw) {
          let inside = 0;
          for (const [x, y] of mm) inside += nearOthers[Math.round(y * ppm + pad) * w + Math.round(x * ppm + pad)] ? 1 : 0;
          if (inside > mm.length / 2) continue; // a speck smoothing folded into another fill
        }
        groups[shadeOf[k]].lines.push(mm);
        thinPaths.push(mm);
      }
      if (useRaw) for (let i = 0; i < thin.length; i++) ink[i] |= thin[i];
    }
  }

  for (let k = 0; k < s.shades; k++) {
    if (!masks[k]) continue;
    const g = groups[shadeOf[k]];
    const thick = thicks[k];
    for (let i = 0; i < thick.length; i++) filled[i] |= thick[i];
    const firstFill = g.fills.length;
    for (const ex of polysFromMask(thick)) g.fills.push(...fillRegion(ex));
    if (s.restPass !== false) {
      g.fills.push(...restLines(masks[k], [...thinPaths, ...g.fills.slice(firstFill)]));
    }
  }

  // Join each shade's lines and fills into as few pours as possible. Hops
  // between pieces may only cross pixels of the same shade (one pixel of
  // slack), so the batter they lay lands where that shade goes anyway.
  const routeOn = (paths, mask) => {
    const near = dilate(mask, w, h, 1);
    const inside = (x, y) => {
      const px = Math.floor(x * ppm + pad), py = Math.floor(y * ppm + pad);
      return px >= 0 && py >= 0 && px < w && py < h && near[py * w + px] === 1;
    };
    const opts = { snap: 1.5 / ppm, dupMax: (s.dupFactor ?? 3) * lw, hopMax: (s.hopFactor ?? 3) * lw, tailMax: (s.tailFactor ?? 6) * lw, inside, step: 0.5 / ppm };
    let routed = paths;
    // A second round sees the trails the first one made, ends and all.
    for (let round = 0; round < (s.routeRounds ?? 2); round++) {
      const before = routed.length;
      routed = routeNetwork(routed, opts);
      if (routed.length >= before && round > 0) break;
    }
    return routed;
  };
  if (s.route !== false) {
    for (const g of groups) {
      if (g.lines.length + g.fills.length < 2) continue;
      const shadeMask = new Uint8Array(w * h);
      for (let k = 0; k < s.shades; k++) {
        if (shadeOf[k] !== g.shade) continue;
        if (masks[k]) for (let i = 0; i < shadeMask.length; i++) shadeMask[i] |= masks[k][i];
        if (lineCls !== cls) for (let i = 0; i < shadeMask.length; i++) if (lineCls[i] === k) shadeMask[i] = 1;
      }
      const routed = routeOn([...g.lines.map((pts) => ({ pts, kind: 'line' })), ...g.fills.map((pts) => ({ pts, kind: 'fill' }))], shadeMask);
      g.lines = routed.filter((it) => it.kind !== 'fill').map((it) => it.pts);
      g.fills = routed.filter((it) => it.kind === 'fill').map((it) => it.pts);
    }
  }
  T.trace = now();

  // Smallest circle around the ink centred on its bounding box: the Circle
  // base uses it, and the UI uses it to size and fit the design.
  let inkCircle = null;
  {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let i = 0; i < ink.length; i++) if (ink[i]) {
      const x = i % w, y = (i / w) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 >= 0) {
      const cx = (x0 + x1 + 1) / 2, cy = (y0 + y1 + 1) / 2;
      let r2 = 0;
      for (let i = 0; i < ink.length; i++) if (ink[i]) {
        const dx = (i % w) + 0.5 - cx, dy = ((i / w) | 0) + 0.5 - cy;
        if (dx * dx + dy * dy > r2) r2 = dx * dx + dy * dy;
      }
      const c = toMm([cx, cy]);
      inkCircle = { cx: c[0], cy: c[1], r: Math.sqrt(r2) / ppm };
    }
  }

  // Base pancake, light, poured last over everything already down (the
  // griddle side is the face you see, so the darker pours still show).
  //   fill:    the design's own shape, solid, no border
  //   outline: the same plus a margin all round
  //   circle:  a circle around the design plus the margin
  let baseRegion = null;
  if (s.base !== 'none' && inkCircle) {
    const lightest = groups[0];
    const spacing = lw * (s.ringSpacing ?? 0.9);
    const before = lightest.base.length;
    if (s.base === 'circle') {
      const r = inkCircle.r + s.baseMargin;
      const ex = { outer: circlePoly(inkCircle.cx, inkCircle.cy, r), holes: [] };
      lightest.base.push(...concentricFill(ex, lw, { spacing }));
      baseRegion = new Uint8Array(w * h);
      const cx = inkCircle.cx * ppm + pad, cy = inkCircle.cy * ppm + pad, rp = r * ppm;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= rp * rp) baseRegion[y * w + x] = 1;
      }
      lightest.base.push(...restLines(baseRegion, lightest.base.slice(before)));
    } else {
      const bridge = lw * ppm; // close gaps narrower than ~2 line widths
      let sil = fillHoles(close(ink, w, h, bridge), w, h);
      const margin = s.base === 'fill' ? 0 : s.baseMargin;
      if (margin > 0) sil = dilate(sil, w, h, margin * ppm);
      baseRegion = sil;
      // Fill base: by default only where the design leaves griddle showing
      // (baseFillOver re-pours the whole shape, as it used to). Outline base:
      // solid unless "Solid outline" is unticked.
      const solid = s.base === 'fill' ? s.baseFillOver === true : s.baseSolid !== false;
      if (solid) {
        for (const ex of polysFromMask(sil)) lightest.base.push(...concentricFill({ outer: ex.outer, holes: [] }, lw, { spacing }));
        lightest.base.push(...restLines(sil, lightest.base.slice(before)));
      } else {
        // Pour the base only where no fill already covers. Outline: thin lines
        // get poured over (that binds line art into one pancake). Fill: lines
        // already poured count as covered too, so only real gaps get batter.
        const covered = s.base === 'fill'
          ? stampCoverage(groups.flatMap((g) => [...g.lines, ...g.fills]))
          : null;
        let gap = new Uint8Array(sil.length);
        for (let i = 0; i < sil.length; i++) gap[i] = sil[i] && !filled[i] && !(covered && covered[i]) ? 1 : 0;
        gap = keepLargeVoids(gap); // little pockets between shapes stay unpoured
        const thick = open(gap, w, h, (lw * ppm) / 2 * 0.85);
        const near = dilate(thick, w, h, 1.5);
        const thinGap = new Uint8Array(gap.length);
        for (let i = 0; i < gap.length; i++) thinGap[i] = gap[i] && !near[i] ? 1 : 0;
        for (const ex of polysFromMask(thick)) lightest.base.push(...concentricFill(ex, lw, { spacing }));
        lightest.base.push(...linesFromMask(thinGap, lw));
        lightest.base.push(...restLines(gap, lightest.base.slice(before)));
      }
    }
    if (s.route !== false && lightest.base.length > 1) {
      lightest.base = routeOn(lightest.base.map((pts) => ({ pts, kind: 'fill' })), baseRegion).map((it) => it.pts);
    }
  }
  T.base = now();

  const real = groups.filter((g) => g.lines.length + g.fills.length).length;
  if (s.shades > 1 && real < s.shades && real > 0) {
    warnings.push(`Only ${real} of the ${s.shades} shades has anything to pour; the others were soft edges around shapes. Setting Batter shades to ${real} gives the same result with less waiting between shades.`);
  }
  const nonEmpty = groups.filter((g) => g.lines.length + g.fills.length + g.base.length);
  if (!nonEmpty.length) warnings.push('Nothing to pour. Try moving the background cutoff or turning on Invert.');

  return {
    groups,
    thresholds,
    transparentBg,
    inkCircle,
    histogram: Array.from(hist),
    classPixels,
    classMap: cls,
    targetCls: s.returnTarget ? lineCls : undefined,
    baseRegion: s.returnTarget ? baseRegion : undefined,
    raster: { w, h, ppm, pad },
    warnings,
    timings: {
      classify: Math.round(T.classify - T.start),
      trace: Math.round(T.trace - T.classify),
      base: Math.round(T.base - T.trace),
    },
  };
}

function now() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

// Exposed for tests.
export { distanceTo };
