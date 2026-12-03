// Geometry helpers. Points are [x, y] arrays in millimetres unless noted.
// Polygon booleans and offsets go through Clipper (integer coordinates), so
// everything is scaled to micrometres on the way in and back on the way out.

const CL = () => globalThis.ClipperLib;
export const SCALE = 1000; // mm -> µm

export function toCPath(pts) {
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    out[i] = { X: Math.round(pts[i][0] * SCALE), Y: Math.round(pts[i][1] * SCALE) };
  }
  return out;
}

export function fromCPath(p) {
  const out = new Array(p.length);
  for (let i = 0; i < p.length; i++) out[i] = [p[i].X / SCALE, p[i].Y / SCALE];
  return out;
}

function treeToExPolys(tree) {
  return CL().JS.PolyTreeToExPolygons(tree).map((e) => ({
    outer: fromCPath(e.outer),
    holes: e.holes.map(fromCPath),
  }));
}

/** Union a set of closed loops with even-odd fill into polygons with holes. */
export function loopsToExPolys(loops) {
  const C = CL();
  const c = new C.Clipper();
  const paths = loops.filter((l) => l.length >= 3).map(toCPath);
  if (!paths.length) return [];
  c.AddPaths(paths, C.PolyType.ptSubject, true);
  const tree = new C.PolyTree();
  c.Execute(C.ClipType.ctUnion, tree, C.PolyFillType.pftEvenOdd, C.PolyFillType.pftEvenOdd);
  return treeToExPolys(tree);
}

/** Offset a polygon-with-holes by delta mm (negative shrinks). */
export function offsetExPoly(ex, delta, arcTol = 0.15) {
  const C = CL();
  const co = new C.ClipperOffset(2, arcTol * SCALE);
  co.AddPaths([ex.outer, ...ex.holes].map(toCPath), C.JoinType.jtRound, C.EndType.etClosedPolygon);
  const tree = new C.PolyTree();
  co.Execute(tree, delta * SCALE);
  return treeToExPolys(tree);
}

export function exPolyArea(ex) {
  const C = CL();
  let a = Math.abs(C.Clipper.Area(toCPath(ex.outer)));
  for (const h of ex.holes) a -= Math.abs(C.Clipper.Area(toCPath(h)));
  return a / (SCALE * SCALE);
}

/** 1 inside, 0 outside, -1 on the boundary. */
export function pointInExPoly(pt, ex) {
  const C = CL();
  const p = { X: Math.round(pt[0] * SCALE), Y: Math.round(pt[1] * SCALE) };
  const o = C.Clipper.PointInPolygon(p, toCPath(ex.outer));
  if (o === 0) return 0;
  for (const h of ex.holes) {
    const r = C.Clipper.PointInPolygon(p, toCPath(h));
    if (r === 1) return 0;
    if (r === -1) return -1;
  }
  return o;
}

/** A regular polygon approximating a circle. */
export function circlePoly(cx, cy, r, n = 120) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Polylines

export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function polylineLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  return L;
}

/** Point at arc length s along a polyline. */
export function pointAtLength(pts, s) {
  if (s <= 0) return pts[0].slice();
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1], pts[i]);
    if (acc + d >= s) {
      const t = d === 0 ? 0 : (s - acc) / d;
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    }
    acc += d;
  }
  return pts[pts.length - 1].slice();
}

function segDist2(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L2 = dx * dx + dy * dy;
  let t = L2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = a[0] + dx * t - p[0], y = a[1] + dy * t - p[1];
  return x * x + y * y;
}

/** Ramer–Douglas–Peucker for an open polyline. */
export function rdp(pts, eps) {
  const n = pts.length;
  if (n < 3 || eps <= 0) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const e2 = eps * eps;
  while (stack.length) {
    const [s, e] = stack.pop();
    let best = -1, bd = e2;
    for (let i = s + 1; i < e; i++) {
      const d = segDist2(pts[i], pts[s], pts[e]);
      if (d > bd) { bd = d; best = i; }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([s, best], [best, e]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

/** RDP for a closed loop (no repeated end point in input or output). */
export function rdpClosed(loop, eps) {
  if (loop.length < 4) return loop.slice();
  // Anchor at the two points farthest apart-ish so the seam doesn't matter.
  let far = 0, fd = -1;
  for (let i = 1; i < loop.length; i++) {
    const d = dist(loop[0], loop[i]);
    if (d > fd) { fd = d; far = i; }
  }
  const a = rdp(loop.slice(0, far + 1), eps);
  const b = rdp(loop.slice(far).concat([loop[0]]), eps);
  return a.slice(0, -1).concat(b.slice(0, -1));
}

/** Chaikin corner cutting on a closed loop; softens marching-squares stairs. */
export function chaikinClosed(loop, iterations = 1) {
  let p = loop;
  for (let k = 0; k < iterations; k++) {
    const out = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    p = out;
  }
  return p;
}

export function chaikinOpen(pts, iterations = 1) {
  let p = pts;
  for (let k = 0; k < iterations; k++) {
    if (p.length < 3) return p;
    const out = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    out.push(p[p.length - 1]);
    p = out;
  }
  return p;
}

/**
 * Nearest point on a closed loop to p.
 * Returns {point, seg, d} where seg is the index of the segment start.
 */
export function nearestOnLoop(loop, p) {
  let best = { point: loop[0], seg: 0, d: Infinity };
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = loop[i], b = loop[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy;
    let t = L2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const q = [a[0] + dx * t, a[1] + dy * t];
    const d = dist(p, q);
    if (d < best.d) best = { point: q, seg: i, d };
  }
  return best;
}

/** Open a closed loop at a point on segment `seg`; returns a polyline that starts and ends at that point. */
export function openLoopAt(loop, seg, point) {
  const n = loop.length;
  const out = [point];
  for (let k = 1; k <= n; k++) {
    const v = loop[(seg + k) % n];
    if (dist(v, out[out.length - 1]) > 1e-6) out.push(v);
  }
  if (dist(out[out.length - 1], point) > 1e-6) out.push(point);
  return out;
}

export function boundsOf(paths) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of paths) for (const [x, y] of p) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}
