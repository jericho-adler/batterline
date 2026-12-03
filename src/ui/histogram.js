// Tone histogram with draggable cut markers between shades.
import { SHADE_COLORS } from './stage.js';

export class Histogram {
  constructor(wrap, canvas, onChange) {
    this.wrap = wrap;
    this.canvas = canvas;
    this.onChange = onChange;
    this.hist = null;
    this.cuts = [];
    this.shadeOf = [];
    this.drag = -1;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
  }

  set(hist, cuts, shadeOf) {
    this.hist = hist;
    this.cuts = cuts.slice();
    this.shadeOf = shadeOf;
    this.draw();
  }

  xOf(v) { return 8 + (v / 256) * (this.w - 16); }
  vOf(x) { return Math.round(((x - 8) / (this.w - 16)) * 256); }

  draw() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.w = r.width; this.h = r.height;
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    const css = getComputedStyle(document.documentElement);
    const line = css.getPropertyValue('--line').trim() || '#ccc';
    const ink = css.getPropertyValue('--ink').trim() || '#222';
    const stripH = 10, barTop = 4, barBot = r.height - stripH - 14;

    // tone strip
    const g = ctx.createLinearGradient(8, 0, r.width - 8, 0);
    g.addColorStop(0, '#000'); g.addColorStop(1, '#fff');
    ctx.fillStyle = g;
    ctx.fillRect(8, r.height - stripH - 4, r.width - 16, stripH);
    ctx.strokeStyle = line;
    ctx.strokeRect(8.5, r.height - stripH - 3.5, r.width - 17, stripH - 1);

    if (!this.hist) return;
    let max = 0;
    for (const v of this.hist) max = Math.max(max, Math.log1p(v));
    const bw = (r.width - 16) / 256;
    for (let i = 0; i < 256; i++) {
      const v = this.hist[i];
      if (!v) continue;
      let cls = this.cuts.findIndex((c) => i < c);
      const hgt = (Math.log1p(v) / max) * (barBot - barTop);
      ctx.fillStyle = cls < 0 ? line : SHADE_COLORS[this.shadeOf[cls]];
      ctx.fillRect(8 + i * bw, barBot - hgt, Math.max(1, bw), hgt);
    }
    // markers
    this.cuts.forEach((c, i) => {
      const x = this.xOf(c);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x, barTop); ctx.lineTo(x, r.height - 4); ctx.stroke();
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.moveTo(x - 6, r.height - 1); ctx.lineTo(x + 6, r.height - 1); ctx.lineTo(x, r.height - 9);
      ctx.fill();
      if (this.drag === i) {
        ctx.font = '500 11px "JetBrains Mono", monospace';
        ctx.textAlign = x > r.width - 40 ? 'right' : 'left';
        ctx.fillText(c >= 256 ? 'all' : String(c), x + (ctx.textAlign === 'right' ? -5 : 5), barTop + 10);
      }
    });
  }

  pick(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    let best = -1, bd = 14;
    this.cuts.forEach((c, i) => { const d = Math.abs(this.xOf(c) - x); if (d < bd) { bd = d; best = i; } });
    return { i: best, x };
  }

  down(e) {
    const { i } = this.pick(e);
    if (i < 0) return;
    this.drag = i;
    this.canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  move(e) {
    if (this.drag < 0) {
      this.canvas.style.cursor = this.pick(e).i >= 0 ? 'ew-resize' : 'default';
      return;
    }
    const r = this.canvas.getBoundingClientRect();
    const v = this.vOf(e.clientX - r.left);
    const i = this.drag;
    const lo = i > 0 ? this.cuts[i - 1] + 1 : 1;
    const hi = i < this.cuts.length - 1 ? this.cuts[i + 1] - 1 : 256;
    this.cuts[i] = Math.max(lo, Math.min(hi, v));
    this.draw();
  }

  up(e) {
    if (this.drag < 0) return;
    this.drag = -1;
    try { this.canvas.releasePointerCapture(e.pointerId); } catch {}
    this.draw();
    this.onChange(this.cuts.slice());
  }
}
