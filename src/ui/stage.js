// Draws the griddle, the pancake, toolpaths, the shade map and print playback.
// World units are millimetres on the griddle; the printable area sits inside it.

export const SHADE_COLORS = ['#f2d7a0', '#dca65c', '#ae6a2c', '#5f3514'];
const SHADE_EDGES = ['#d9b679', '#b97f38', '#86491a', '#3b1f0a'];
const MARGIN = 8; // mm of bench around the plate

export class Stage {
  constructor(canvas, machine) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.machine = machine;
    this.dpr = 1;
    this.k = 1;
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2.5, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(r.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * this.dpr));
    this.cssW = r.width;
    this.k = r.width / (this.machine.griddle.w + MARGIN * 2);
  }

  /** Printable-area mm -> CSS px */
  toPx([x, y]) {
    const a = this.machine.area;
    return [(MARGIN + a.left + x) * this.k, (MARGIN + a.top + y) * this.k];
  }

  /** CSS px -> printable-area mm */
  toArea(px, py) {
    const a = this.machine.area;
    return [px / this.k - MARGIN - a.left, py / this.k - MARGIN - a.top];
  }

  begin() {
    const { ctx } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.drawPlate();
  }

  drawPlate() {
    const { ctx, k } = this;
    const g = this.machine.griddle, a = this.machine.area;
    const x = MARGIN * k, y = MARGIN * k, w = g.w * k, h = g.h * k;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 18 * (k / 1.6);
    ctx.shadowOffsetY = 4;
    roundRect(ctx, x, y, w, h, 14 * k);
    const grad = ctx.createLinearGradient(x, y, x + w * 0.3, y + h);
    grad.addColorStop(0, '#34393d');
    grad.addColorStop(1, '#1f2326');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
    // cooking surface sheen
    ctx.save();
    roundRect(ctx, x + 6 * k, y + 6 * k, w - 12 * k, h - 12 * k, 10 * k);
    const sheen = ctx.createRadialGradient(x + w * 0.35, y + h * 0.3, 0, x + w * 0.35, y + h * 0.3, w * 0.7);
    sheen.addColorStop(0, '#2c3134');
    sheen.addColorStop(1, '#202427');
    ctx.fillStyle = sheen;
    ctx.fill();
    ctx.restore();

    // printable area with mm ruler
    const [ax, ay] = this.toPx([0, 0]);
    const aw = a.w * k, ah = a.h * k;
    ctx.save();
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ax + 0.5, ay + 0.5, aw, ah);
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,255,255,0.34)';
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.font = `${Math.max(9, 3.6 * k)}px "JetBrains Mono", monospace`;
    ctx.textBaseline = 'bottom';
    for (let mm = 0; mm <= a.w; mm += 10) {
      const px = ax + mm * k;
      const major = mm % 50 === 0;
      ctx.beginPath();
      ctx.moveTo(px, ay - (major ? 7 : 3.5) * (k / 1.6));
      ctx.lineTo(px, ay);
      ctx.stroke();
      if (major && mm > 0 && this.cssW > 420) ctx.fillText(String(mm), px + 3, ay - 2);
    }
    ctx.restore();
  }

  /** Static pancake: lightest pours first, darkest on top (the griddle side once flipped). */
  drawPancake(ordered, lw, { alpha = 1 } = {}) {
    const { ctx, k } = this;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const shade of [0, 1, 2, 3]) {
      const g = ordered.find((o) => o.shade === shade);
      if (!g) continue;
      const path = new Path2D();
      for (const p of g.paths) {
        const [x0, y0] = this.toPx(p[0]);
        path.moveTo(x0, y0);
        if (p.length === 1) path.lineTo(x0 + 0.01, y0);
        for (let i = 1; i < p.length; i++) { const [x, y] = this.toPx(p[i]); path.lineTo(x, y); }
      }
      ctx.strokeStyle = SHADE_EDGES[shade];
      // Batter spreads a little once it lands; draw it ~10% wider than the line.
      ctx.lineWidth = lw * 1.22 * k;
      ctx.stroke(path);
      ctx.strokeStyle = SHADE_COLORS[shade];
      ctx.lineWidth = lw * 1.1 * k;
      ctx.stroke(path);
    }
    ctx.restore();
  }

  drawPaths(sim) {
    const { ctx } = this;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // travel
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(160,200,255,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const s of sim.segs) if (!s.flow) {
      const a = this.toPx(s.a), b = this.toPx(s.b);
      ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    // pour
    for (const shade of [0, 1, 2, 3]) {
      ctx.beginPath();
      for (const s of sim.segs) if (s.flow && s.shade === shade) {
        const a = this.toPx(s.a), b = this.toPx(s.b);
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      }
      ctx.strokeStyle = shade === 3 ? '#f0a65a' : SHADE_COLORS[shade];
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    // pump-on points
    ctx.fillStyle = '#ff6b4a';
    for (const d of sim.dwells) if (d.flow) {
      const p = this.toPx(d.p);
      ctx.beginPath(); ctx.arc(p[0], p[1], 2.4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  drawShadeMap(mapCanvas, rects) {
    const { ctx } = this;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    for (const r of rects) {
      const [x, y] = this.toPx([r.x, r.y]);
      ctx.drawImage(mapCanvas, x, y, r.w * this.k, r.h * this.k);
    }
    ctx.restore();
  }

  /**
   * Playback: everything poured up to time t, seen from the griddle side
   * (the face you see once it's flipped), so darker, earlier pours sit on top
   * of the lighter batter poured over them later.
   */
  drawPlayback(sim, t, lw, { alpha = 1, nozzle = true } = {}) {
    const { ctx, k } = this;
    const paths = [0, 1, 2, 3].map(() => new Path2D());
    const dots = [0, 1, 2, 3].map(() => []);
    let cur = null, pumping = false;
    for (const d of sim.dwells) {
      if (d.t0 >= t) break;
      if (d.flow) dots[d.shade].push([d.p, Math.min(1, (t - d.t0) / Math.max(0.001, d.t1 - d.t0))]);
      if (d.t1 >= t) { cur = d.p; pumping = d.flow; }
    }
    for (const s of sim.segs) {
      if (s.t0 >= t) break;
      const f = Math.min(1, (t - s.t0) / Math.max(1e-6, s.t1 - s.t0));
      const b = [s.a[0] + (s.b[0] - s.a[0]) * f, s.a[1] + (s.b[1] - s.a[1]) * f];
      if (f < 1) { cur = b; pumping = s.flow; }
      if (!s.flow) continue;
      const pa = this.toPx(s.a), pb = this.toPx(b);
      paths[s.shade].moveTo(pa[0], pa[1]);
      paths[s.shade].lineTo(pb[0], pb[1]);
    }
    if (!cur) {
      const last = [...sim.segs].reverse().find((s) => s.t1 <= t);
      cur = last ? last.b : sim.segs.length ? sim.segs[0].a : null;
    }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const shade of [0, 1, 2, 3]) {
      ctx.strokeStyle = SHADE_EDGES[shade];
      ctx.lineWidth = lw * 1.22 * k;
      ctx.stroke(paths[shade]);
      ctx.strokeStyle = SHADE_COLORS[shade];
      ctx.lineWidth = lw * 1.1 * k;
      ctx.stroke(paths[shade]);
      ctx.fillStyle = SHADE_COLORS[shade];
      for (const [p, f] of dots[shade]) {
        const [x, y] = this.toPx(p);
        ctx.beginPath();
        ctx.arc(x, y, lw * 0.6 * Math.sqrt(f) * k, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    if (nozzle && cur && t < sim.total) this.nozzle(cur, pumping);
    ctx.restore();
  }

  nozzle(p, pumping) {
    const { ctx } = this;
    const [x, y] = this.toPx(p);
    ctx.save();
    ctx.strokeStyle = pumping ? '#ff6b4a' : 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 12, y); ctx.lineTo(x - 4, y); ctx.moveTo(x + 4, y); ctx.lineTo(x + 12, y);
    ctx.moveTo(x, y - 12); ctx.lineTo(x, y - 4); ctx.moveTo(x, y + 4); ctx.lineTo(x, y + 12);
    ctx.stroke();
    ctx.restore();
  }

  outline(rects, active, { handles = false, label = '' } = {}) {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = active ? 'rgba(255,190,110,0.9)' : 'rgba(255,255,255,0.22)';
    ctx.setLineDash(active ? [] : [2, 4]);
    ctx.lineWidth = 1;
    for (const r of rects) {
      const [x, y] = this.toPx([r.x, r.y]);
      ctx.strokeRect(x + 0.5, y + 0.5, r.w * this.k, r.h * this.k);
    }
    ctx.setLineDash([]);
    if (handles) {
      for (const r of rects) {
        for (const c of [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]) {
          const [x, y] = this.toPx(c);
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#d98a2b';
          ctx.lineWidth = 1.5;
          ctx.fillRect(x - 4.5, y - 4.5, 9, 9);
          ctx.strokeRect(x - 4.5, y - 4.5, 9, 9);
        }
      }
    }
    if (label && rects.length) {
      const [x, y] = this.toPx([rects[0].x, rects[0].y]);
      ctx.font = '500 12px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width;
      const ly = y > 28 ? y - 24 : y + 8;
      ctx.fillStyle = 'rgba(20,22,24,0.85)';
      ctx.fillRect(x, ly, tw + 14, 20);
      ctx.fillStyle = '#ffd8a6';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + 7, ly + 10);
    }
    ctx.restore();
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
