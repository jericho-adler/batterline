// Marching squares: binary mask -> closed boundary loops.
//
// Cells sit between four pixel centres. Each crossing point lies on a cell
// edge midpoint and is shared by exactly two cells; segments are oriented so
// the inside is always on the same side, which makes every crossing point
// the start of exactly one segment. Following start -> end links walks each
// boundary as a closed loop. Saddles keep diagonal pixels apart, so the
// result agrees with 4-connected regions.
//
// Output coordinates are in pixel units where pixel (i, j) covers
// [i, i+1) x [j, j+1).

export function traceContours(mask, w, h) {
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : mask[y * w + x]);
  const W2 = 2 * w + 6;
  const key = (X2, Y2) => (Y2 + 3) * W2 + (X2 + 3);
  const next = new Map();

  const addSeg = (p, q, cx, cy) => {
    // p, q are doubled coords [X2, Y2]; (cx, cy) a doubled inside corner.
    const cross = (q[0] - p[0]) * (cy - p[1]) - (q[1] - p[1]) * (cx - p[0]);
    if (cross < 0) { const t = p; p = q; q = t; }
    next.set(key(p[0], p[1]), q);
  };

  for (let y = -1; y < h; y++) {
    for (let x = -1; x < w; x++) {
      const tl = at(x, y), tr = at(x + 1, y), br = at(x + 1, y + 1), bl = at(x, y + 1);
      const s = tl + tr + br + bl;
      if (s === 0 || s === 4) continue;
      const T = [2 * x + 1, 2 * y], R = [2 * x + 2, 2 * y + 1];
      const B = [2 * x + 1, 2 * y + 2], L = [2 * x, 2 * y + 1];
      const cTL = [2 * x, 2 * y], cTR = [2 * x + 2, 2 * y];
      const cBR = [2 * x + 2, 2 * y + 2], cBL = [2 * x, 2 * y + 2];

      if (s === 2 && tl === br) {
        // Saddle: cut each set corner off on its own.
        if (tl) {
          addSeg(L, T, cTL[0], cTL[1]);
          addSeg(R, B, cBR[0], cBR[1]);
        } else {
          addSeg(T, R, cTR[0], cTR[1]);
          addSeg(B, L, cBL[0], cBL[1]);
        }
        continue;
      }
      const pts = [];
      if (tl !== tr) pts.push(T);
      if (tr !== br) pts.push(R);
      if (br !== bl) pts.push(B);
      if (bl !== tl) pts.push(L);
      const c = tl ? cTL : tr ? cTR : br ? cBR : cBL;
      addSeg(pts[0], pts[1], c[0], c[1]);
    }
  }

  const loops = [];
  const seen = new Set();
  for (const [k0, first] of next) {
    if (seen.has(k0)) continue;
    const loop = [];
    let k = k0;
    let q = first;
    let guard = next.size + 5;
    while (!seen.has(k) && guard-- > 0) {
      seen.add(k);
      loop.push([q[0] / 2 + 0.5, q[1] / 2 + 0.5]);
      k = key(q[0], q[1]);
      q = next.get(k);
      if (!q) break;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}
