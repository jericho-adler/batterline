// Routes a network of traced paths into as few continuous pours as possible.
//
// Centerlines come out of the skeleton as separate pieces from junction to
// junction, and small rings fill the blobs where lines cross; poured one by
// one, a lattice turns into hundreds of pump starts. Here the pieces become a
// graph (ends that meet are one vertex) and are walked as Euler trails, so the
// pump stays on through every junction.
//
// A vertex where an odd number of pieces meet forces a trail to end there, so
// a connected piece of the network with 2n odd vertices needs n pours. The
// router removes odd vertices in pairs where that's cheap, cheapest first:
//   - pour straight across from one odd vertex to another, when `inside` says
//     the hop only crosses batter of this shade;
//   - re-pour the short stretch between two odd vertices that are close along
//     the lines (a few millimetres re-poured costs far less than a new start:
//     flow wait, end dwell and a blob of batter);
//   - an end that stops near the middle of another pour (a T, which no trail
//     can pass through): re-pour the stretch from it to the nearest other odd
//     vertex, and hang it off that pour with a hop out and back.
// A ring on its own (a small blob's fill) or a short piece on its own joins
// its nearest neighbour the same way. Each change is kept only if it still
// saves a pour when its turn comes. PancakeBot's own designs re-pour freely
// (the official Eiffel Tower file pours its lattice about twice over), so a
// little re-pouring is in keeping with how the bot is used.

import { dist, polylineLength } from './geom.js';

/** Chains in, chains out: routes plain polylines (kept for callers without kinds). */
export function routeChains(chains, opts = {}) {
  return routeNetwork(chains.map((pts) => ({ pts, kind: 'line' })), opts).map((it) => it.pts);
}

/**
 * @param items   [{pts: [[x,y],...], kind}] in mm; single points (dots) pass through
 * @param snap    ends closer than this (mm) are the same vertex
 * @param dupMax  longest stretch (mm) worth re-pouring to avoid a new start
 * @param hopMax  longest straight hop (mm) to pour across (needs `inside`)
 * @param tailMax longest piece on its own (mm) worth pouring there and back to
 *                hang it off a neighbour (needs `inside`)
 * @param inside  (x, y) => true where batter of this shade belongs
 * @param step    sampling step (mm) when checking a hop against `inside`
 * @returns       [{pts, kind}], kind 'fill' when every piece of a trail was a fill
 */
export function routeNetwork(items, { snap = 0.6, dupMax = 10, hopMax = 0, tailMax = 0, inside = null, step = 0.25 } = {}) {
  const out = items.filter((it) => it.pts.length < 2);
  const chains = items.filter((it) => it.pts.length >= 2);
  if (chains.length < 2) return out.concat(chains);
  const hops = hopMax > 0 && typeof inside === 'function';

  const canHop = (a, b) => {
    const d = dist(a, b);
    if (d > hopMax) return false;
    const n = Math.max(1, Math.ceil(d / step));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      if (!inside(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return false;
    }
    return true;
  };

  // --- vertices: snap chain ends on a grid
  const verts = [];
  const vgrid = new Map();
  const cellOf = (v, size) => Math.floor(v / size);
  const vid = (p) => {
    const cx = cellOf(p[0], snap), cy = cellOf(p[1], snap);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const list = vgrid.get(`${cx + dx},${cy + dy}`);
      if (list) for (const i of list) if (dist(verts[i], p) <= snap) return i;
    }
    const i = verts.length;
    verts.push(p);
    const k = `${cx},${cy}`;
    if (!vgrid.has(k)) vgrid.set(k, []);
    vgrid.get(k).push(i);
    return i;
  };
  const E = chains.map((c) => ({ a: vid(c.pts[0]), b: vid(c.pts[c.pts.length - 1]), pts: c.pts, kind: c.kind, len: polylineLength(c.pts), dups: 0, splits: [] }));
  const V = verts.length;
  const adj = Array.from({ length: V }, () => []);
  E.forEach((e, i) => { adj[e.a].push(i); adj[e.b].push(i); });

  // --- components (union-find) and odd vertices per component
  const uf = new Int32Array(V).map((_, i) => i);
  const find = (x) => { while (uf[x] !== x) { uf[x] = uf[uf[x]]; x = uf[x]; } return x; };
  const odd = new Uint8Array(V);
  const oddIn = new Int32Array(V);
  const size = new Int32Array(V); // pieces per component
  for (let v = 0; v < V; v++) odd[v] = adj[v].length & 1; // a loop edge appears twice, counting 2
  const union = (x, y) => {
    x = find(x); y = find(y);
    if (x === y) return x;
    uf[y] = x;
    oddIn[x] += oddIn[y];
    size[x] += size[y];
    return x;
  };
  for (const e of E) { const r = union(e.a, e.b); size[r]++; }
  for (let v = 0; v < V; v++) if (odd[v]) oddIn[find(v)]++;

  // --- candidate changes, cheapest first
  const cands = [];
  const oddList = [];
  for (let v = 0; v < V; v++) if (odd[v]) oddList.push(v);

  // (1) re-pour the stretch between two odd vertices close along the lines
  if (dupMax > 0 && oddList.length > 2) {
    for (const s of oddList) {
      const d = new Map([[s, 0]]), via = new Map();
      const heap = [[0, s]];
      while (heap.length) {
        heap.sort((x, y) => y[0] - x[0]);
        const [du, u] = heap.pop();
        if (du > d.get(u)) continue;
        if (u > s && odd[u]) {
          const path = [];
          for (let v = u; v !== s; v = via.get(v)[0]) path.push(via.get(v)[1]);
          cands.push({ type: 'dup', cost: du, s, t: u, path });
        }
        for (const ei of adj[u]) {
          const e = E[ei];
          const w = e.a === u ? e.b : e.a;
          const nd = du + e.len;
          if (nd <= dupMax && nd < (d.has(w) ? d.get(w) : Infinity)) { d.set(w, nd); via.set(w, [u, ei]); heap.push([nd, w]); }
        }
      }
    }
  }

  if (hops) {
    // (2) pour straight across from one odd vertex to another
    const og = new Map();
    for (const v of oddList) {
      const k = `${cellOf(verts[v][0], hopMax)},${cellOf(verts[v][1], hopMax)}`;
      if (!og.has(k)) og.set(k, []);
      og.get(k).push(v);
    }
    const nearOdd = (p, fn) => {
      const cx = cellOf(p[0], hopMax), cy = cellOf(p[1], hopMax);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const list = og.get(`${cx + dx},${cy + dy}`);
        if (list) for (const v of list) fn(v);
      }
    };
    for (const s of oddList) {
      nearOdd(verts[s], (t) => {
        if (t <= s) return;
        const d = dist(verts[s], verts[t]);
        if (d <= hopMax && canHop(verts[s], verts[t])) cands.push({ type: 'hop', cost: d, s, t });
      });
    }

    // (3) a component with no odd vertex (a ring on its own), or a short
    // piece on its own poured there and back, joins its nearest neighbour:
    // out and back along a hop to any point of it, or one hop to an odd vertex.
    const sgrid = new Map();
    E.forEach((e, ei) => {
      for (let i = 0; i + 1 < e.pts.length; i++) {
        const p = e.pts[i], q = e.pts[i + 1];
        const x0 = cellOf(Math.min(p[0], q[0]), hopMax), x1 = cellOf(Math.max(p[0], q[0]), hopMax);
        const y0 = cellOf(Math.min(p[1], q[1]), hopMax), y1 = cellOf(Math.max(p[1], q[1]), hopMax);
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
          const k = `${x},${y}`;
          if (!sgrid.has(k)) sgrid.set(k, []);
          sgrid.get(k).push(ei, i);
        }
      }
    });
    const project = (p, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
      let t = L2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      return { t, q: [a[0] + dx * t, a[1] + dy * t] };
    };
    const sampleStep = Math.max(step * 2, Math.min(1, hopMax / 4));
    E.forEach((e, ei) => {
      const root = find(e.a);
      const ring = oddIn[root] === 0;
      const tail = !ring && size[root] === 1 && e.len <= tailMax;
      if (!ring && !tail) return;
      const base = tail ? e.len : 0; // a tail is poured twice
      const best = new Map(); // target component -> best candidate
      const offer = (c) => {
        const prev = best.get(c.roots[1]);
        if (!prev || c.cost < prev.cost) best.set(c.roots[1], c);
      };
      for (let i = 0; i + 1 < e.pts.length; i++) {
        const a = e.pts[i], b = e.pts[i + 1];
        const n = Math.max(1, Math.ceil(dist(a, b) / sampleStep));
        for (let k = 0; k <= n; k++) {
          if (k === n && i + 2 < e.pts.length) break; // the next segment starts here
          const tt = k / n, p = [a[0] + (b[0] - a[0]) * tt, a[1] + (b[1] - a[1]) * tt];
          const cx = cellOf(p[0], hopMax), cy = cellOf(p[1], hopMax);
          // to any point of another component: out and back (pours the hop twice)
          for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
            const list = sgrid.get(`${cx + dx},${cy + dy}`);
            if (!list) continue;
            for (let j = 0; j < list.length; j += 2) {
              const oi = list[j], si = list[j + 1], o = E[oi];
              const r2 = find(o.a);
              if (r2 === root) continue;
              const pr = project(p, o.pts[si], o.pts[si + 1]);
              const d = dist(p, pr.q);
              const prev = best.get(r2);
              if (d > hopMax || (prev && base + 2 * d >= prev.cost)) continue;
              if (!canHop(p, pr.q)) continue;
              offer({ type: 'lollipop', cost: base + 2 * d, tail, ring: ei, ringAt: [i, tt], p, other: oi, otherAt: [si, pr.t], q: pr.q, roots: [root, r2] });
            }
          }
          // or once, to an odd vertex
          nearOdd(p, (v) => {
            const r2 = find(v);
            if (r2 === root) return;
            const d = dist(p, verts[v]);
            const prev = best.get(r2);
            if (d > hopMax || (prev && base + d >= prev.cost)) return;
            if (!canHop(p, verts[v])) return;
            offer({ type: 'spur', cost: base + d, tail, ring: ei, ringAt: [i, tt], p, v, roots: [root, r2] });
          });
        }
      }
      for (const c of best.values()) cands.push(c);
    });

    // (4) an end that stops near the middle of another pour (a T): pour the
    // stretch from it to the nearest other odd vertex twice, then hang it off
    // that pour with a hop out and back.
    if (tailMax > 0) for (const s0 of oddList) {
      const d = new Map([[s0, 0]]), via = new Map();
      const heap = [[0, s0]];
      let found = null;
      while (heap.length && !found) {
        heap.sort((x, y) => y[0] - x[0]);
        const [du, u] = heap.pop();
        if (du > d.get(u)) continue;
        if (u !== s0 && odd[u]) {
          const path = [];
          for (let v = u; v !== s0; v = via.get(v)[0]) path.push(via.get(v)[1]);
          found = { u, len: du, path };
          break;
        }
        for (const ei of adj[u]) {
          const e = E[ei];
          const w = e.a === u ? e.b : e.a;
          const nd = du + e.len;
          if (nd <= tailMax && nd < (d.has(w) ? d.get(w) : Infinity)) { d.set(w, nd); via.set(w, [u, ei]); heap.push([nd, w]); }
        }
      }
      if (!found) continue;
      const root = find(s0), p = verts[s0];
      const best = new Map();
      const cx = cellOf(p[0], hopMax), cy = cellOf(p[1], hopMax);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const list = sgrid.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (let j = 0; j < list.length; j += 2) {
          const oi = list[j], si = list[j + 1], o = E[oi];
          const r2 = find(o.a);
          if (r2 === root) continue;
          const pr = project(p, o.pts[si], o.pts[si + 1]);
          const dd = dist(p, pr.q), cost = found.len + 2 * dd;
          const prev = best.get(r2);
          if (dd > hopMax || (prev && cost >= prev.cost)) continue;
          if (!canHop(p, pr.q)) continue;
          best.set(r2, { type: 'tee', cost, s: s0, u: found.u, path: found.path, other: oi, otherAt: [si, pr.t], q: pr.q, roots: [root, r2] });
        }
      }
      for (const c of best.values()) cands.push(c);
    }
  }

  // --- accept changes cheapest first, each only if it still saves a pour
  cands.sort((x, y) => x.cost - y.cost);
  const extra = []; // hop edges: [p, q]
  // A change rejected early (say, it would only have closed a small piece
  // into a ring) can pay off once later changes have joined that piece to
  // others, so go over the list again while anything still changes.
  for (let pass = 0, again = true; again && pass < 4; pass++) {
  again = false;
  for (const c of cands) {
    if (c.done) continue;
    if (c.type === 'tee') {
      const ra = find(c.s), rb = find(E[c.other].a);
      if (!odd[c.s] || !odd[c.u] || (ra === rb && oddIn[ra] < 4)) continue;
      const r = union(ra, rb);
      oddIn[r] -= 2;
      odd[c.s] = odd[c.u] = 0;
      for (const ei of c.path) E[ei].dups++;
      E[c.other].splits.push(c.otherAt);
      extra.push([verts[c.s], c.q], [c.q, verts[c.s]]);
      c.done = again = true;
    } else if (c.type === 'dup' || c.type === 'hop') {
      if (!odd[c.s] || !odd[c.t]) continue;
      const rs = find(c.s), rt = find(c.t);
      if (rs === rt && oddIn[rs] < 4) continue; // would only close a trail into a circuit
      const r = union(rs, rt);
      oddIn[r] -= 2;
      odd[c.s] = odd[c.t] = 0;
      if (c.type === 'dup') for (const ei of c.path) E[ei].dups++;
      else extra.push([verts[c.s], verts[c.t]]);
      c.done = again = true;
    } else {
      const [ra, rb] = c.roots.map(find);
      if (ra === rb) continue;
      const e = E[c.ring];
      if (c.tail) {
        // still a piece on its own, and neither end has been paired since
        if (size[ra] !== 1 || !odd[e.a] || !odd[e.b]) continue;
      } else if (oddIn[ra] !== 0) continue;
      if (c.type === 'spur' && !odd[c.v]) continue;
      const r = union(ra, rb);
      if (c.tail) {
        e.dups++; // there and back: both ends become even
        odd[e.a] = odd[e.b] = 0;
        oddIn[r] -= 2;
      }
      e.splits.push(c.ringAt);
      if (c.type === 'lollipop') {
        E[c.other].splits.push(c.otherAt);
        extra.push([c.p, c.q], [c.q, c.p]);
      } else {
        odd[c.v] = 0; // the joining point becomes the trail's end instead
        extra.push([c.p, verts[c.v]]);
      }
      c.done = again = true;
    }
  }
  }

  // --- rebuild the graph with the splits, repeats and hops, then walk it
  const pieces = [];
  for (const e of E) {
    const parts = splitAt(e.pts, e.splits);
    for (let r = 0; r <= e.dups; r++) for (const pts of parts) pieces.push({ pts, kind: e.kind });
  }
  for (const [p, q] of extra) pieces.push({ pts: [p, q], kind: 'hop' });
  return out.concat(eulerTrails(pieces, snap));
}

/** Cuts a polyline at [segment, t] positions; returns the pieces in order. */
function splitAt(pts, at) {
  if (!at.length) return [pts];
  const cuts = at.slice().sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const parts = [];
  let cur = [pts[0]];
  let ci = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    while (ci < cuts.length && cuts[ci][0] === i) {
      const t = cuts[ci][1];
      const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (dist(cur[cur.length - 1], p) > 1e-9) cur.push(p);
      if (cur.length >= 2) parts.push(cur);
      cur = [p];
      ci++;
    }
    if (dist(cur[cur.length - 1], b) > 1e-9) cur.push(b);
  }
  if (cur.length >= 2) parts.push(cur);
  return parts.length ? parts : [pts];
}

/**
 * Euler trails over pieces: odd vertices hang off one virtual vertex so every
 * degree is even; walk circuits (Hierholzer), then cut them at the virtual
 * edges. Each trail becomes one polyline.
 */
function eulerTrails(pieces, snap) {
  const verts = [];
  const grid = new Map();
  const cell = (v) => Math.floor(v / snap);
  const vid = (p) => {
    const cx = cell(p[0]), cy = cell(p[1]);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const list = grid.get(`${cx + dx},${cy + dy}`);
      if (list) for (const i of list) if (dist(verts[i], p) <= snap) return i;
    }
    const i = verts.length;
    verts.push(p);
    const k = `${cx},${cy}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
    return i;
  };
  const edges = pieces.map((pc) => ({ a: vid(pc.pts[0]), b: vid(pc.pts[pc.pts.length - 1]), pts: pc.pts, kind: pc.kind }));
  const V = verts.length;
  const VIRT = V;
  const adj = Array.from({ length: V + 1 }, () => []);
  edges.forEach((e, i) => { adj[e.a].push(i); adj[e.b].push(i); });
  for (let v = 0; v < V; v++) if (adj[v].length % 2) {
    const ni = edges.length;
    edges.push({ a: VIRT, b: v, virtual: true });
    adj[VIRT].push(ni);
    adj[v].push(ni);
  }
  const used = new Uint8Array(edges.length);
  const ptr = new Int32Array(V + 1);
  const nextEdge = (v) => {
    const list = adj[v];
    while (ptr[v] < list.length && used[list[ptr[v]]]) ptr[v]++;
    return ptr[v] < list.length ? list[ptr[v]] : -1;
  };
  const trails = [];
  const walk = (start) => {
    const stack = [[start, -1, -1]];
    const steps = [];
    while (stack.length) {
      const [v] = stack[stack.length - 1];
      const ei = nextEdge(v);
      if (ei < 0) {
        const [w, e, from] = stack.pop();
        if (e >= 0) steps.push([e, from, w]);
        continue;
      }
      used[ei] = 1;
      const e = edges[ei];
      stack.push([e.a === v ? e.b : e.a, ei, v]);
    }
    steps.reverse();
    let cur = [];
    const flush = () => { if (cur.length) trails.push(cur); cur = []; };
    for (const [ei, from] of steps) {
      if (edges[ei].virtual) { flush(); continue; }
      cur.push([ei, from]);
    }
    flush();
  };
  if (adj[VIRT].length) walk(VIRT);
  for (let v = 0; v < V; v++) if (nextEdge(v) >= 0) walk(v);

  const out = [];
  for (const t of trails) {
    const poly = [];
    let allFill = true, anyReal = false;
    for (const [ei, from] of t) {
      const e = edges[ei];
      if (e.kind !== 'hop') { anyReal = true; if (e.kind !== 'fill') allFill = false; }
      const pts = e.a === from ? e.pts : e.pts.slice().reverse();
      for (const p of pts) if (!poly.length || dist(poly[poly.length - 1], p) > 1e-6) poly.push(p);
    }
    if (poly.length) out.push({ pts: poly, kind: anyReal && allFill ? 'fill' : 'line' });
  }
  return out;
}

