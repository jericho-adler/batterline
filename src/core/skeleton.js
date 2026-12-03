// Centerlines: Zhang–Suen thinning, staircase cleanup, then walking the
// one-pixel skeleton into polylines between endpoints and junctions.
// Masks must have a background border at least one pixel wide.

export function thin(mask, w, h) {
  const img = Uint8Array.from(mask);
  for (let x = 0; x < w; x++) { img[x] = 0; img[(h - 1) * w + x] = 0; }
  for (let y = 0; y < h; y++) { img[y * w] = 0; img[y * w + w - 1] = 0; }
  let active = [];
  for (let i = 0; i < img.length; i++) if (img[i]) active.push(i);
  const del = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let j = 0; j < active.length; j++) {
        const i = active[j];
        if (!img[i]) continue;
        const p2 = img[i - w], p3 = img[i - w + 1], p4 = img[i + 1], p5 = img[i + w + 1];
        const p6 = img[i + w], p7 = img[i + w - 1], p8 = img[i - 1], p9 = img[i - w - 1];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const A = (!p2 && p3 ? 1 : 0) + (!p3 && p4 ? 1 : 0) + (!p4 && p5 ? 1 : 0) + (!p5 && p6 ? 1 : 0) +
          (!p6 && p7 ? 1 : 0) + (!p7 && p8 ? 1 : 0) + (!p8 && p9 ? 1 : 0) + (!p9 && p2 ? 1 : 0);
        if (A !== 1) continue;
        if (pass === 0) {
          if (p2 && p4 && p6) continue;
          if (p4 && p6 && p8) continue;
        } else {
          if (p2 && p4 && p8) continue;
          if (p2 && p6 && p8) continue;
        }
        del.push(i);
      }
      for (const i of del) img[i] = 0;
      if (del.length) changed = true;
    }
    active = active.filter((i) => img[i]);
  }
  removeStairs(img, w, h);
  return img;
}

// Ring order: N, NE, E, SE, S, SW, W, NW
function ringOffsets(w) {
  return [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1];
}

/** Delete pixels whose removal keeps their neighbours 8-connected (turns 4-connected stairs into clean diagonals). */
function removeStairs(img, w, h) {
  const off = ringOffsets(w);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!img[i]) continue;
      const r = off.map((o) => img[i + o]);
      const cnt = r.reduce((a, b) => a + b, 0);
      if (cnt < 2) continue;
      // Count 8-connected components among set ring pixels.
      // Adjacent ring positions touch; so do two edge neighbours one corner apart (N-E, E-S, S-W, W-N).
      const comp = new Int8Array(8).fill(-1);
      let nComp = 0;
      for (let s = 0; s < 8; s++) {
        if (!r[s] || comp[s] >= 0) continue;
        const st = [s];
        comp[s] = nComp;
        while (st.length) {
          const a = st.pop();
          const nb = [(a + 1) % 8, (a + 7) % 8];
          if (a % 2 === 0) nb.push((a + 2) % 8, (a + 6) % 8);
          for (const b of nb) if (r[b] && comp[b] < 0) { comp[b] = nComp; st.push(b); }
        }
        nComp++;
      }
      if (nComp === 1) img[i] = 0;
    }
  }
}

/**
 * Walk a thinned image into chains of pixel indices.
 * Returns [{pts: [[x,y],...], endA, endB}] where endA/endB are 'tip' | 'joint' | 'loop'.
 */
export function traceSkeleton(img, w, h) {
  const off = ringOffsets(w);
  const deg = (i) => {
    let c = 0;
    for (const o of off) c += img[i + o];
    return c;
  };
  const visited = new Set();
  const ek = (a, b) => (a < b ? a * 8 + off.indexOf(b - a) : b * 8 + off.indexOf(a - b));
  const chains = [];
  const toPt = (i) => [(i % w) + 0.5, ((i / w) | 0) + 0.5];

  const walk = (start, first) => {
    const idx = [start, first];
    visited.add(ek(start, first));
    let prev = start, cur = first;
    while (deg(cur) === 2 && cur !== start) {
      let nxt = -1;
      for (const o of off) {
        const j = cur + o;
        if (img[j] && j !== prev && !visited.has(ek(cur, j))) { nxt = j; break; }
      }
      if (nxt < 0) break;
      visited.add(ek(cur, nxt));
      idx.push(nxt);
      prev = cur; cur = nxt;
    }
    return idx;
  };

  const kind = (i) => {
    const d = deg(i);
    return d <= 1 ? 'tip' : d === 2 ? 'loop' : 'joint';
  };

  for (let i = 0; i < img.length; i++) {
    if (!img[i]) continue;
    const d = deg(i);
    if (d === 2) continue;
    if (d === 0) { chains.push({ pts: [toPt(i)], endA: 'tip', endB: 'tip' }); continue; }
    for (const o of off) {
      const j = i + o;
      if (img[j] && !visited.has(ek(i, j))) {
        const idx = walk(i, j);
        chains.push({ pts: idx.map(toPt), endA: kind(idx[0]), endB: kind(idx[idx.length - 1]) });
      }
    }
  }
  // Closed loops with no endpoints or junctions.
  for (let i = 0; i < img.length; i++) {
    if (!img[i] || deg(i) !== 2) continue;
    for (const o of off) {
      const j = i + o;
      if (img[j] && !visited.has(ek(i, j))) {
        const idx = walk(i, j);
        chains.push({ pts: idx.map(toPt), endA: 'loop', endB: 'loop' });
        break;
      }
    }
  }
  return chains;
}

/**
 * Skeletonise a mask and return polylines in pixel units.
 * A branch ending in a free tip counts as a thinning artefact (and is cut)
 * when it's shorter than `spur`, or, given the distance map `dist`, shorter
 * than about the stroke's half-width where it joins: real arms, like the
 * bars of an F, stick out further than the stroke is thick.
 */
export function centerlines(mask, w, h, { spur = 4, minLength = 3, dist = null } = {}) {
  const sk = thin(mask, w, h);
  const chains = traceSkeleton(sk, w, h);
  const len = (pts) => {
    let L = 0;
    for (let k = 1; k < pts.length; k++) L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    return L;
  };
  const out = [];
  for (const c of chains) {
    const L = len(c.pts);
    const tips = (c.endA === 'tip') + (c.endB === 'tip');
    if (tips === 1) {
      let limit = spur;
      if (dist) {
        const j = c.endA === 'joint' ? c.pts[0] : c.pts[c.pts.length - 1];
        limit = Math.min(spur, 1.3 * dist[Math.floor(j[1]) * w + Math.floor(j[0])] + 1);
      }
      if (L < limit) continue; // spur hanging off a junction
    }
    if (tips === 2 && L < minLength) continue; // speck
    out.push(c.pts);
  }
  return out;
}
