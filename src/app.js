// Batterline UI glue: picture in, settings, preview, playback, export.
import { SHADE_MAP, rasterPadding } from './core/plan.js';
import { placeGroups, orderForPour, layoutCopies, outOfBounds } from './core/order.js';
import { toGcode, makeMapper, DEFAULT_MACHINE, SHADE_NAMES } from './core/gcode.js';
import { simulate } from './core/sim.js';
import { makeZip } from './core/zip.js';
import { Stage, SHADE_COLORS } from './ui/stage.js';
import { Histogram } from './ui/histogram.js';
import { SAMPLE_SVG, SAMPLE_NAME } from './sample.js';

const VERSION = '1.0.0';
const STORE_KEY = 'batterline:settings:v1';
const MACHINE = DEFAULT_MACHINE;
const AREA = MACHINE.area;

const DEFAULTS = {
  brightness: 0, contrast: 0, smoothing: 0.3, invert: false,
  shades: 3, mode: 'fill', fillPattern: 'zigzag', fillAngle: 23, thinDetails: true,
  base: 'none', baseMargin: 4, baseSolid: true, baseFillOver: false,
  width: 160, copies: 1,
  // Pour timing and fill density match the official PancakeBot files
  // (PancakePainter 1.4 exports by PancakeBot's creator, 2022): 782 ms wait
  // for flow, 493 ms dwell, pump off ~1 mm before a line ends, 30 s between
  // shades, and fill rings ~2.9 mm apart (0.9 x a 3.2 mm line).
  lineWidth: 3.2, curveTolerance: 0.35, minArea: 6, joinDist: 2.5, minVoid: 40, ringSpacing: 1.2,
  speed: 70, startWait: 782, endWait: 493, preShutoff: 1, shadeChangeWait: 30, mirror: true,
  useColorSpeed: false, speedLight: 100, speedMedium: 80, speedMDark: 80, speedDark: 50,
};

// key, label, type, options. `trace` = needs a re-trace when it changes.
const CONTROLS = [
  { sec: 'picture', key: 'brightness', label: 'Brightness', type: 'range', min: -100, max: 100, step: 1, trace: true },
  { sec: 'picture', key: 'contrast', label: 'Contrast', type: 'range', min: -100, max: 100, step: 1, trace: true },
  { sec: 'picture', key: 'smoothing', label: 'Smoothing', type: 'range', min: 0, max: 3, step: 0.1, unit: 'mm', trace: true },
  { sec: 'picture', key: 'invert', label: 'Invert tones (light lines on dark)', type: 'check', trace: true },

  { sec: 'style', key: 'mode', label: 'Trace as', type: 'seg', options: [['fill', 'Filled shapes'], ['lines', 'Line art']], trace: true },
  { sec: 'style', key: 'fillPattern', label: 'Fill pattern', type: 'seg', options: [['rings', 'Rings'], ['zigzag', 'Zigzag']], trace: true, show: (s) => s.mode === 'fill' },
  { sec: 'style', key: 'fillAngle', label: 'Zigzag angle', type: 'range', min: 0, max: 179, step: 1, unit: '°', trace: true, show: (s) => s.mode === 'fill' && s.fillPattern === 'zigzag' },
  { sec: 'style', key: 'thinDetails', label: 'Pour thin details as single lines', type: 'check', trace: true, show: (s) => s.mode === 'fill' },
  { sec: 'style', key: 'base', label: 'Base pancake (light, poured last)', type: 'seg', options: [['none', 'None'], ['fill', 'Fill'], ['silhouette', 'Outline'], ['circle', 'Circle']], trace: true },
  { sec: 'style', key: 'baseSolid', label: 'Solid outline, poured over the design', type: 'check', trace: true, show: (s) => s.base === 'silhouette' },
  { sec: 'style', key: 'baseFillOver', label: 'Pour over the whole design (much slower)', type: 'check', trace: true, show: (s) => s.base === 'fill' },
  { sec: 'style', key: 'ringSpacing', label: 'Line spacing (× line width)', type: 'range', min: 0.8, max: 2, step: 0.05, unit: '×', trace: true, show: (s) => s.mode === 'fill' || s.base !== 'none' },
  { sec: 'style', key: 'minVoid', label: 'Only fill gaps larger than', type: 'range', min: 0, max: 150, step: 5, unit: 'mm²', trace: true },
  { sec: 'style', key: 'baseMargin', label: 'Base margin', type: 'range', min: 0, max: 20, step: 0.5, unit: 'mm', trace: true, show: (s) => s.base === 'silhouette' || s.base === 'circle' },

  { sec: 'size', key: 'width', label: 'Width', type: 'range', min: 20, max: 440, step: 1, unit: 'mm', trace: true },
  { sec: 'size', key: 'copies', label: 'Copies', type: 'seg', options: [[1, '1'], [2, '2'], [4, '4'], [6, '6'], [8, '8']], trace: true },

  { sec: 'bot', key: 'lineWidth', label: 'Batter line width', type: 'num', min: 2, max: 15, step: 0.5, unit: 'mm', trace: true },
  { sec: 'bot', key: 'speed', label: 'Speed', type: 'num', min: 5, max: 100, step: 1, unit: '%' },
  { sec: 'bot', key: 'startWait', label: 'Wait for flow', type: 'num', min: 0, max: 5000, step: 10, unit: 'ms' },
  { sec: 'bot', key: 'endWait', label: 'Dwell at line end', type: 'num', min: 0, max: 5000, step: 10, unit: 'ms' },
  { sec: 'bot', key: 'preShutoff', label: 'Pump off before end', type: 'num', min: 0, max: 80, step: 0.5, unit: 'mm' },
  { sec: 'bot', key: 'shadeChangeWait', label: 'Wait between shades', type: 'num', min: 0, max: 300, step: 1, unit: 's' },
  { sec: 'bot', key: 'joinDist', label: 'Keep pouring across gaps under', type: 'num', min: 0, max: 10, step: 0.5, unit: 'mm' },
  { sec: 'bot', key: 'curveTolerance', label: 'Curve tolerance', type: 'num', min: 0.05, max: 2, step: 0.05, unit: 'mm', trace: true },
  { sec: 'bot', key: 'minArea', label: 'Skip specks under', type: 'num', min: 0, max: 200, step: 1, unit: 'mm²', trace: true },
  { sec: 'bot', key: 'mirror', label: 'Mirror for flipping', type: 'check' },
  { sec: 'bot', key: 'useColorSpeed', label: 'Separate speed per shade', type: 'check' },
  { sec: 'bot', key: 'speedDark', label: 'Dark speed', type: 'num', min: 5, max: 100, step: 1, unit: '%', show: (s) => s.useColorSpeed },
  { sec: 'bot', key: 'speedMDark', label: 'Medium dark speed', type: 'num', min: 5, max: 100, step: 1, unit: '%', show: (s) => s.useColorSpeed },
  { sec: 'bot', key: 'speedMedium', label: 'Medium speed', type: 'num', min: 5, max: 100, step: 1, unit: '%', show: (s) => s.useColorSpeed },
  { sec: 'bot', key: 'speedLight', label: 'Light speed', type: 'num', min: 5, max: 100, step: 1, unit: '%', show: (s) => s.useColorSpeed },
];

const $ = (id) => document.getElementById(id);

// Defaults from before the official-file comparison. A saved value that still
// equals one of these was never changed by hand, so it moves to the new default.
const OLD_DEFAULTS = { lineWidth: 6, startWait: 350, endWait: 250, preShutoff: 15, shadeChangeWait: 15, minVoid: 0 };

const state = {
  s: loadSettings(),
  img: null, imgName: '', imgW: 0, imgH: 0, rotation: 0,
  stretch: null,      // height/width when unlocked and stretched; null = picture's own proportions
  lockAspect: true,
  dirty: false,       // a re-trace is pending, so the preview is a scaled stand-in
  thresholds: null,
  pos: [AREA.w / 2, AREA.h / 2],
  plan: null, planDesign: null,
  ordered: null, gcode: null, sim: null,
  view: 'pancake',
  t: 0, playing: false,
};

// ---------------------------------------------------------------------------
// Settings

function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch {}
  const s = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (k in saved && typeof saved[k] === typeof DEFAULTS[k]) s[k] = saved[k];
  for (const [k, v] of Object.entries(OLD_DEFAULTS)) if (saved[k] === v) s[k] = DEFAULTS[k];
  // One-time moves to new defaults, by settings version (v): v2 switched the
  // fill to zigzag. After that the saved choice is kept as usual.
  if (!(saved.v >= 2)) s.fillPattern = DEFAULTS.fillPattern;
  return s;
}

const SETTINGS_VERSION = 2;
function saveSettings() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ ...state.s, v: SETTINGS_VERSION })); } catch {}
}

function buildControls() {
  for (const c of CONTROLS) {
    const host = document.querySelector(`[data-section="${c.sec}"]`);
    const el = document.createElement('div');
    el.className = 'field';
    el.dataset.key = c.key;
    const id = `ctl-${c.key}`;
    if (c.type === 'range') {
      el.innerHTML = `<label for="${id}"><span></span><output></output></label><input type="range" id="${id}">`;
      const inp = el.querySelector('input');
      Object.assign(inp, { min: c.min, max: c.max, step: c.step });
      inp.addEventListener('input', () => setSetting(c, parseFloat(inp.value), { live: true }));
      inp.addEventListener('change', () => setSetting(c, parseFloat(inp.value)));
    } else if (c.type === 'check') {
      el.innerHTML = `<label class="check"><input type="checkbox" id="${id}"><span></span></label>`;
      const inp = el.querySelector('input');
      inp.addEventListener('change', () => setSetting(c, inp.checked));
    } else if (c.type === 'seg') {
      el.innerHTML = `<span class="lab"></span><div class="seg" role="group"></div>`;
      const seg = el.querySelector('.seg');
      seg.setAttribute('aria-label', c.label);
      for (const [v, text] of c.options) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.dataset.v = String(v);
        b.addEventListener('click', () => setSetting(c, v));
        seg.appendChild(b);
      }
    } else if (c.type === 'num') {
      el.className = 'num';
      el.innerHTML = `<label for="${id}"></label><span class="box"><input type="number" id="${id}" inputmode="decimal"><span class="u"></span></span>`;
      const inp = el.querySelector('input');
      Object.assign(inp, { min: c.min, max: c.max, step: c.step });
      el.querySelector('.u').textContent = c.unit || '';
      inp.addEventListener('change', () => {
        let v = parseFloat(inp.value);
        if (Number.isNaN(v)) v = DEFAULTS[c.key];
        v = Math.min(c.max, Math.max(c.min, v));
        setSetting(c, v);
      });
    }
    const lab = c.type === 'seg' ? el.querySelector('.lab') : c.type === 'num' ? el.querySelector('label') : el.querySelector('label > span');
    lab.textContent = c.label;
    host.appendChild(el);
    c.el = el;
  }
}

function syncControls() {
  const s = state.s;
  for (const c of CONTROLS) {
    const el = c.el;
    el.hidden = c.show ? !c.show(s) : false;
    if (c.type === 'range') {
      const inp = el.querySelector('input');
      if (c.key === 'width') inp.max = String(Math.floor(maxWidth()));
      inp.value = String(s[c.key]);
      el.querySelector('output').textContent = fmtVal(c, s[c.key]);
    } else if (c.type === 'check') {
      el.querySelector('input').checked = !!s[c.key];
    } else if (c.type === 'seg') {
      for (const b of el.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === String(s[c.key])));
    } else if (c.type === 'num') {
      const inp = el.querySelector('input');
      if (document.activeElement !== inp) inp.value = String(s[c.key]);
    }
  }
  for (const b of $('shades-seg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(+b.dataset.v === s.shades));
  const ar = aspect();
  const fmt = (v) => String(Math.round(v * 2) / 2);
  if (document.activeElement !== $('dim-w')) $('dim-w').value = state.img ? fmt(s.width) : '';
  if (document.activeElement !== $('dim-h')) $('dim-h').value = state.img ? fmt(s.width * ar) : '';
  $('lock-btn').setAttribute('aria-pressed', String(state.lockAspect));
  $('lock-btn').title = state.lockAspect ? 'Proportions locked' : 'Proportions unlocked: width and height scale separately';
  $('lock-icon').innerHTML = state.lockAspect
    ? '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'
    : '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>';
  $('unstretch-btn').hidden = !isStretched();
  $('sizeline').textContent = state.img
    ? `${copiesLabel()}${isStretched() ? ' · stretched' : ''}${s.base === 'circle' ? ` · base circle ⌀${Math.round(footprint(s.width).w - 2 * SPREAD)} mm` : ''} · max ${Math.floor(maxWidth())} mm wide · drawable area ${AREA.w} × ${AREA.h} mm`
    : '';
}

function copiesLabel() {
  return state.s.copies > 1 ? `${state.s.copies} pancakes` : '1 pancake';
}

function fmtVal(c, v) {
  if (c.key === 'brightness' || c.key === 'contrast') return (v > 0 ? '+' : '') + v;
  return `${Number(v.toFixed(2))}${c.unit ? ' ' + c.unit : ''}`;
}

function setSetting(c, v, { live = false } = {}) {
  state.s[c.key] = v;
  // Anything that changes how far the batter reaches re-checks the fit.
  if (['copies', 'base', 'baseMargin'].includes(c.key)) fitWidth();
  if (['width', 'copies', 'base', 'baseMargin'].includes(c.key)) clampPos();
  syncControls();
  if (live && c.type === 'range') {
    // Cheap live feedback while dragging; the real work runs on release.
    if (!c.trace || c.key === 'width') queueRelayout();
    return;
  }
  saveSettings();
  if (c.trace) scheduleTrace(); else relayout();
}

// ---------------------------------------------------------------------------
// Geometry of the placed design

const MIN_W = 20;

/** The picture's own height/width, after rotation. */
function imageAspect() {
  if (!state.img) return 1;
  const rot = state.rotation % 2 === 1;
  return rot ? state.imgW / state.imgH : state.imgH / state.imgW;
}

/** Height/width of the design on the griddle (differs from the picture when stretched). */
function aspect() {
  return state.stretch || imageAspect();
}

function isStretched() {
  return !!state.stretch && Math.abs(state.stretch / imageAspect() - 1) > 0.005;
}

/** Resize to width w (mm), keeping the current proportions. Live = still dragging. */
function setSize(w, { live = false } = {}) {
  const max = maxWidth();
  w = Math.round(Math.min(max, Math.max(MIN_W, w)) * 2) / 2;
  state.s.width = w > max ? Math.floor(max * 2) / 2 : w;
  clampPos();
  syncControls();
  if (live) { queueRelayout(); return; }
  saveSettings();
  relayout();
  scheduleTrace();
}

/** Free stretch: set both width and height (mm). */
function setStretch(w, h, { live = false } = {}) {
  w = Math.round(Math.max(MIN_W, w) * 2) / 2;
  h = Math.max(10, h);
  state.stretch = h / w;
  state.s.width = w;
  fitWidth();
  setSize(state.s.width, { live });
}

let relayoutQueued = false;
function queueRelayout() {
  if (relayoutQueued) return;
  relayoutQueued = true;
  requestAnimationFrame(() => { relayoutQueued = false; relayout(); });
}

// Batter spreads a couple of millimetres past where it's poured.
const SPREAD = 2;
// Clear space between the batter edges of neighbouring copies.
const COPY_GAP = 8;

/**
 * Where the batter will reach for a design W mm wide: a w × h box whose centre
 * sits (dx, dy) from the picture's centre. With the Circle base that box is the
 * circle; otherwise it's the picture plus the base margin.
 */
function footprint(W) {
  const s = state.s, H = W * aspect();
  if (s.base === 'circle') {
    const c = circleRatios();
    const r = c.r * W + s.baseMargin + SPREAD;
    return { w: 2 * r, h: 2 * r, dx: c.ox * W, dy: c.oy * H };
  }
  const e = (s.base === 'silhouette' ? s.baseMargin : 0) + SPREAD;
  return { w: W + 2 * e, h: H + 2 * e, dx: 0, dy: 0 };
}

/**
 * The circle around the ink, relative to the design's size, from the last trace.
 * Before a trace, the picture's corners (a circle at least as big as the real one).
 */
function circleRatios() {
  const p = state.plan, d = state.planDesign;
  if (p && d && p.inkCircle) {
    return { r: p.inkCircle.r / d.w, ox: (p.inkCircle.cx - d.w / 2) / d.w, oy: (p.inkCircle.cy - d.h / 2) / d.h };
  }
  return { r: Math.hypot(1, aspect()) / 2, ox: 0, oy: 0 };
}

function fitsAt(W) {
  const f = footprint(W);
  if (state.s.copies > 1) {
    const L = layoutCopies(state.s.copies, AREA, f.h / f.w, COPY_GAP);
    return f.w <= L.maxW + 1e-6;
  }
  return f.w <= AREA.w + 1e-6 && f.h <= AREA.h + 1e-6;
}

/** Widest design whose batter (circle base included) stays on the drawable area. */
function maxWidth() {
  if (!fitsAt(MIN_W)) return MIN_W;
  let lo = MIN_W, hi = 2 * (AREA.w + AREA.h);
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (fitsAt(m)) lo = m; else hi = m;
  }
  return lo;
}

function fitWidth() {
  const m = maxWidth();
  if (state.s.width > m) state.s.width = Math.floor(m * 2) / 2;
}

/** Keep the footprint (not just the picture) inside the drawable area. */
function clampPos() {
  const f = footprint(state.s.width);
  const keep = (c, size, span) => (size >= span ? span / 2 : Math.min(span - size / 2, Math.max(size / 2, c)));
  const cx = keep(state.pos[0] + f.dx, f.w, AREA.w), cy = keep(state.pos[1] + f.dy, f.h, AREA.h);
  state.pos = [cx - f.dx, cy - f.dy];
}

/** Design rectangles (top-left + size, mm) at the size the user has set. */
function designRects() {
  if (!state.planDesign) return [];
  const w = state.s.width, h = state.s.width * aspect();
  if (state.s.copies > 1) {
    const f = footprint(w);
    const L = layoutCopies(state.s.copies, AREA, f.h / f.w, COPY_GAP, f.w);
    return L.centers.map(([cx, cy]) => ({ x: cx - f.dx - w / 2, y: cy - f.dy - h / 2, w, h }));
  }
  return [{ x: state.pos[0] - w / 2, y: state.pos[1] - h / 2, w, h }];
}

// ---------------------------------------------------------------------------
// Tracing (in a worker when the browser allows it)

let worker = null;
let workerFailed = false;
let jobId = 0;
let traceTimer = 0;
let mainThreadPlan = null;

function initWorker() {
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => onPlan(e.data);
    worker.onerror = (e) => {
      e.preventDefault?.();
      console.warn('Tracing worker failed; tracing on the main thread instead.', e.message || e);
      worker = null;
      workerFailed = true;
      scheduleTrace(0);
    };
  } catch (err) {
    worker = null;
    workerFailed = true;
  }
}

function scheduleTrace(delay = 140) {
  clearTimeout(traceTimer);
  traceTimer = setTimeout(runTrace, delay);
  if (state.img) {
    state.dirty = true;
    $('busy').hidden = false;
    $('export-btn').disabled = true;
    updateBotButtons();
  }
}

function rasterize() {
  const s = state.s;
  const ar = aspect();
  const dw = s.width, dh = s.width * ar;
  const ppm = Math.max(2, Math.min(4, Math.sqrt(1.8e6 / (dw * dh))));
  const pad = rasterPadding({ ...s, ppm });
  const iw = Math.max(4, Math.round(dw * ppm)), ih = Math.max(4, Math.round(dh * ppm));
  const W = iw + 2 * pad, H = ih + 2 * pad;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(pad + iw / 2, pad + ih / 2);
  ctx.rotate((state.rotation * Math.PI) / 2);
  const rot = state.rotation % 2 === 1;
  const sw = rot ? ih : iw, sh = rot ? iw : ih;
  ctx.drawImage(state.img, -sw / 2, -sh / 2, sw, sh);
  const id = ctx.getImageData(0, 0, W, H);
  return { raster: { data: id.data, width: W, height: H, ppm, pad }, design: { w: dw, h: dh, ppm, pad, iw, ih } };
}

async function runTrace() {
  if (!state.img) return;
  const id = ++jobId;
  const { raster, design } = rasterize();
  const settings = { ...state.s, ppm: raster.ppm, thresholds: state.thresholds };
  state.pendingDesign = design;
  $('busy').hidden = false;
  if (worker && !workerFailed) {
    worker.postMessage({ id, raster, settings, design }, [raster.data.buffer]);
    return;
  }
  try {
    if (!mainThreadPlan) {
      await import('./vendor/clipper.js');
      mainThreadPlan = (await import('./core/plan.js')).buildPlan;
    }
    // Let the "Tracing" indicator paint first.
    await new Promise((r) => setTimeout(r, 16));
    if (id !== jobId) return;
    onPlan({ id, plan: mainThreadPlan(raster, settings), design });
  } catch (err) {
    onPlan({ id, error: String(err.stack || err) });
  }
}

function onPlan({ id, plan, error, design }) {
  if (id !== jobId) return;
  $('busy').hidden = true;
  state.dirty = false;
  if (error) {
    console.error(error);
    toast('Tracing failed on this picture. Try a smaller width or fewer shades.');
    return;
  }
  state.plan = plan;
  state.planDesign = design || state.pendingDesign;
  state.thresholds = plan.thresholds.slice();
  clampPos();
  syncControls();
  buildShadeMap();
  updateShadesPanel();
  relayout();
}

// ---------------------------------------------------------------------------
// Placement -> pour order -> GCode -> simulation

function exportOptions() {
  const s = state.s;
  return {
    appName: 'Batterline', version: VERSION, machine: MACHINE,
    speed: s.speed, startWait: s.startWait, endWait: s.endWait, preShutoff: s.preShutoff,
    shadeChangeWait: s.shadeChangeWait, mirror: s.mirror, lineWidth: s.lineWidth,
    fillPattern: s.mode === 'lines' ? 'lines' : s.fillPattern,
    useColorSpeed: s.useColorSpeed,
    colorSpeeds: [s.speedLight, s.speedMedium, s.speedMDark, s.speedDark],
  };
}

function relayout() {
  if (!state.plan) { render(); return; }
  const rects = designRects();
  const d = state.planDesign;
  // Until the re-trace at the new size lands, stretch the old trace to fit.
  const scale = rects.length ? [rects[0].w / d.w, rects[0].h / d.h] : [1, 1];
  const placed = placeGroups(state.plan.groups, rects.map((r) => [r.x, r.y]), scale);
  const mapper = makeMapper(MACHINE, state.s.mirror);
  state.ordered = orderForPour(placed, { joinDist: state.s.joinDist, start: mapper.fromBot(0, 0) });
  const g = toGcode(state.ordered, exportOptions());
  state.gcode = g;
  state.sim = simulate(g.text, {
    fromBot: mapper.fromBot,
    startFeed: Math.round((state.s.speed / 100) * MACHINE.botSpeedMax),
    groupShades: state.ordered.map((o) => o.shade),
  });
  state.oob = outOfBounds(state.ordered, AREA);
  if (state.t > state.sim.total) state.t = state.sim.total;
  updateStats();
  updateCode();
  render();
}

// ---------------------------------------------------------------------------
// Rendering

let stage;
let shadeMapCanvas = null;

function buildShadeMap() {
  const p = state.plan, d = state.planDesign;
  if (!p || !d) return;
  const { w, h, pad } = p.raster;
  const cv = document.createElement('canvas');
  cv.width = d.iw; cv.height = d.ih;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(d.iw, d.ih);
  const shadeOf = SHADE_MAP[state.s.shades] || SHADE_MAP[3];
  const rgb = SHADE_COLORS.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  for (let y = 0; y < d.ih; y++) {
    for (let x = 0; x < d.iw; x++) {
      const c = p.classMap[(y + pad) * w + (x + pad)];
      const o = (y * d.iw + x) * 4;
      if (c === 255 || shadeOf[c] === undefined) continue;
      const col = rgb[shadeOf[c]];
      img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  shadeMapCanvas = cv;
  void h;
}

let raf = 0;
function render() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(draw);
}

function draw() {
  stage.begin();
  if (state.view === 'live') { drawLive(); return; }
  const rects = designRects();
  const lw = state.s.lineWidth;
  if (!state.ordered) return;
  const scrubbing = state.playing || state.t > 0;
  if (scrubbing && state.sim) {
    stage.drawPlayback(state.sim, state.t, lw);
  } else if (state.view === 'pancake') {
    stage.drawPancake(state.ordered, lw);
  } else if (state.view === 'paths') {
    stage.drawPancake(state.ordered, lw, { alpha: 0.22 });
    stage.drawPaths(state.sim);
  } else if (state.view === 'image' && shadeMapCanvas) {
    stage.drawShadeMap(shadeMapCanvas, rects);
  }
  if (!scrubbing) {
    const busy = gesture && gesture.type !== 'move';
    stage.outline(rects, !!gesture, {
      handles: true,
      label: busy ? `${Math.round(state.s.width)} × ${Math.round(state.s.width * aspect())} mm` : '',
    });
  }
  updateClock();
}

// ---------------------------------------------------------------------------
// Panels

const shadeName = (shade) => SHADE_NAMES[shade];
const ORD = ['1st', '2nd', '3rd', '4th', '5th'];

function updateShadesPanel() {
  const p = state.plan;
  const shadeOf = SHADE_MAP[state.s.shades];
  if (p) histo.set(p.histogram, state.thresholds, shadeOf);
  const legend = $('legend');
  legend.textContent = '';
  if (!p) return;
  const total = p.classPixels.reduce((a, b) => a + b, 0) || 1;
  const pourOrder = [...new Set(shadeOf.slice().sort((a, b) => b - a))];
  shadeOf.forEach((shade, k) => {
    const li = document.createElement('li');
    const sw = document.createElement('span');
    sw.className = 'sw'; sw.style.background = SHADE_COLORS[shade];
    const name = document.createElement('span');
    name.textContent = `${shadeName(shade)} `;
    const em = document.createElement('em');
    em.textContent = `poured ${ORD[pourOrder.indexOf(shade)]}`;
    name.appendChild(em);
    const pct = document.createElement('span');
    pct.className = 'pct';
    pct.textContent = `${Math.round((p.classPixels[k] / total) * 100)}%`;
    li.append(sw, name, pct);
    legend.appendChild(li);
  });
  const li = document.createElement('li');
  li.innerHTML = '<span class="sw none"></span><span></span><span class="pct"></span>';
  li.children[1].textContent = p.transparentBg ? 'Transparent areas ' : 'Lightest tones ';
  const em2 = document.createElement('em');
  em2.textContent = 'no batter';
  li.children[1].appendChild(em2);
  legend.appendChild(li);
}

function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function updateStats() {
  const sim = state.sim, s = state.s;
  $('st-time').textContent = sim ? fmtTime(sim.total) : '–';
  $('st-pours').textContent = sim ? String(sim.pours) : '–';
  $('st-batter').innerHTML = sim ? `${(sim.pourLen / 1000).toFixed(1)}<small> m</small>` : '–';
  $('st-shades').textContent = state.ordered ? String(state.ordered.length) : '–';
  const d = state.planDesign;
  $('st-size').innerHTML = d ? `${Math.round(d.w)}×${Math.round(d.h)}<small> mm</small>` : '–';
  const notes = [];
  if (state.plan) notes.push(...state.plan.warnings);
  if (state.gcode && state.gcode.clamped) notes.push(`${state.gcode.clamped} points fell outside the drawable area and were pulled to its edge.`);
  if (sim && s.copies > 1 && s.copies * (state.plan?.groups.reduce((a, g) => a + g.fills.length, 0) || 0) > 400) {
    notes.push('That is a lot of pours. Fewer copies or a wider batter line will print faster.');
  }
  const ul = $('notes');
  ul.textContent = '';
  for (const n of notes) { const li = document.createElement('li'); li.textContent = n; ul.appendChild(li); }
  $('export-btn').disabled = !state.gcode || !state.gcode.paths || state.dirty;
  updateBotButtons();
}

function updateCode() {
  const g = state.gcode;
  if (!g) return;
  const lines = g.text.split('\n');
  const shown = 400;
  $('code-meta').textContent = `${lines.length.toLocaleString()} lines · ${(g.text.length / 1024).toFixed(0)} KB`;
  $('code-pre').textContent = lines.slice(0, shown).join('\n') + (lines.length > shown ? `\n… ${lines.length - shown} more lines (Copy all or Export for the full file)` : '');
}

function updateClock() {
  if (state.view === 'live') return; // the Live tab sets its own clock
  const total = state.sim ? state.sim.total : 0;
  $('clock').textContent = `${fmtTime(state.t)} / ${fmtTime(total)}`;
  if (document.activeElement !== $('scrub')) $('scrub').value = String(total ? Math.round((state.t / total) * 1000) : 0);
}

// ---------------------------------------------------------------------------
// Playback

let lastTick = 0;
function setPlaying(on) {
  state.playing = on;
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play the print');
  $('play-icon').innerHTML = on ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
  $('view-hint').textContent = on || state.t > 0
    ? 'Print playback, seen from the griddle side (how it looks once flipped). Rewind to zero to go back.'
    : viewHints[state.view];
  if (on) {
    if (state.sim && state.t >= state.sim.total) state.t = 0;
    lastTick = performance.now();
    requestAnimationFrame(tick);
  } else render();
}

function tick(now) {
  if (!state.playing) return;
  const dt = (now - lastTick) / 1000;
  lastTick = now;
  state.t += dt * parseFloat($('speed').value);
  if (state.sim && state.t >= state.sim.total) {
    state.t = state.sim.total;
    draw();
    setPlaying(false);
    return;
  }
  draw();
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Picture loading

async function loadImageFrom(src, name) {
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
  try {
    await img.decode();
  } catch {
    toast(`Couldn't read ${name}. Try a PNG, JPG, GIF, WebP or SVG.`);
    return;
  }
  state.img = img;
  state.imgName = name;
  state.imgW = img.naturalWidth || 1000;
  state.imgH = img.naturalHeight || 1000;
  state.rotation = 0;
  state.stretch = null;
  state.lockAspect = true;
  state.thresholds = null;
  state.plan = state.planDesign = state.ordered = state.gcode = state.sim = null;
  state.t = 0;
  setPlaying(false);
  $('thumb').src = src;
  $('pic-name').textContent = name;
  $('pic-meta').textContent = `${state.imgW} × ${state.imgH} px`;
  fitWidth();
  state.pos = [AREA.w / 2, AREA.h / 2];
  clampPos();
  syncControls();
  scheduleTrace(0);
}

function loadFile(file) {
  if (!file) return;
  if (!/^image\//.test(file.type) && !/\.svg$/i.test(file.name)) {
    toast(`${file.name} isn't an image.`);
    return;
  }
  loadImageFrom(URL.createObjectURL(file), file.name);
}

function loadSample() {
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(SAMPLE_SVG);
  if (state.s.shades !== 3) { state.s.shades = 3; }
  loadImageFrom(url, SAMPLE_NAME);
}

// ---------------------------------------------------------------------------
// Export

let downloadsApi = null;
if (window.claude && typeof window.claude.use === 'function') {
  window.claude.use('downloads').then((d) => { downloadsApi = d; }).catch(() => {});
}

function baseName() {
  return (state.imgName || 'pancake').replace(/\.[a-z0-9]+$/i, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'pancake';
}

async function exportGcode() {
  if (!state.gcode) return;
  const name = `${baseName()}.gcode`;
  const text = state.gcode.text;
  if (downloadsApi) {
    // The viewer only saves common file types, so the .gcode travels in a .zip.
    const zip = makeZip([{ name, data: text }]);
    try {
      await downloadsApi.save({ filename: `${baseName()}.zip`, data: new Blob([zip]) });
      toast(`Saved ${baseName()}.zip. Unzip it and copy ${name} to the PancakeBot's SD card.`);
    } catch (err) {
      if (err && err.code === 'declined') return;
      toast('Saving isn\'t available here. Use Copy all in the GCode panel instead.');
    }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Saved ${name}. Upload it in Mainsail, or use Send to bot / Print now.`);
}

// ---------------------------------------------------------------------------
// PancakeBot over Moonraker (Klipper). Works when Batterline is served by the
// nginx site that proxies Moonraker's API (http://localhost:8080), so the API is
// on the same origin. Elsewhere the bot buttons stay hidden.

const BOT_FOLDER = 'batterline';
const bot = { reachable: false, klippy: null, job: null, busy: false, progress: 0, homed: '',
  file: '', elapsed: 0, message: '', filePos: 0, pos: null, pump: false,
  power: true }; // remembered by Klipper (bot_power); the board can't sense it
// The progress panel: shown while a print runs, then keeps the result until closed.
const jobView = { watching: false, dismissed: false };

async function botFetch(path, opts) {
  const r = await fetch(path, { cache: 'no-store', ...opts });
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) {
    const msg = body?.error?.message || `${r.status} ${r.statusText}`;
    throw new Error(msg);
  }
  return body?.result ?? body;
}

async function refreshBot() {
  try {
    const res = await botFetch('/printer/objects/query?webhooks&print_stats&virtual_sdcard&toolhead&motion_report&output_pin%20air_pump&save_variables');
    bot.reachable = true;
    bot.klippy = res.status.webhooks.state;          // ready / startup / shutdown / error
    // When Klipper isn't ready the other objects are missing
    bot.job = res.status.print_stats?.state ?? null; // standby / printing / paused / complete / cancelled / error
    bot.progress = res.status.virtual_sdcard?.progress ?? 0;
    bot.homed = res.status.toolhead?.homed_axes ?? '';
    bot.file = res.status.print_stats?.filename ?? '';
    bot.elapsed = res.status.print_stats?.total_duration ?? 0;
    bot.message = res.status.print_stats?.message ?? '';
    bot.filePos = res.status.virtual_sdcard?.file_position ?? 0;
    bot.pos = res.status.motion_report?.live_position ?? null;   // [x, y, z, e] in bot mm
    bot.pump = (res.status['output_pin air_pump']?.value ?? 0) > 0;
    const pv = res.status.save_variables?.variables?.bot_power;
    if (pv !== undefined) bot.power = !!Number(pv);
  } catch {
    // Moonraker answers even when Klipper is down; no answer means we aren't next to it.
    if (!bot.reachable) { updateBotButtons(); return; }
    bot.klippy = 'offline';
  }
  updateBotButtons();
  updateJobView();
  $('live-tab').hidden = !bot.reachable;
  if (state.view === 'live') { loadLiveFile(); liveHint(); render(); }
}

// Poll every second while a print runs (smooth progress), every 3 s otherwise.
function startBotPolling() {
  let timer = 0;
  const tick = async () => {
    clearTimeout(timer);
    try { await refreshBot(); } catch (err) { console.error('bot status', err); } // never let one bad update stop the loop
    const fast = bot.job === 'printing' || bot.job === 'paused';
    // Faster still while you're watching the Live tab, so the nozzle moves smoothly
    timer = setTimeout(tick, fast ? (state.view === 'live' ? 400 : 1000) : 3000);
  };
  tick();
  // Browsers slow timers in background tabs: catch up as soon as you look again
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  window.addEventListener('focus', () => tick());
  $('job-close').addEventListener('click', () => { jobView.dismissed = true; updateJobView(); });
}

function fmtDuration(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

function updateJobView() {
  const panel = $('job');
  const running = bot.klippy === 'ready' && (bot.job === 'printing' || bot.job === 'paused');
  if (running) {
    if (!jobView.watching) jobView.dismissed = false; // a new print always shows
    jobView.watching = true;
  }
  // After a print: keep showing its result (done / cancelled / error / e-stop) until closed.
  const finished = jobView.watching && !running;
  const show = bot.reachable && (running || finished) && !jobView.dismissed;
  panel.hidden = !show;
  if (!show) { if (!running && jobView.dismissed) jobView.watching = false; return; }

  const stopped = bot.klippy !== 'ready';
  let label, cls, pct = bot.progress;
  if (running) { label = bot.job === 'paused' ? 'Paused' : 'Printing'; cls = bot.job === 'paused' ? 'paused' : ''; }
  else if (stopped) { label = 'Stopped (emergency stop or error)'; cls = 'failed'; }
  else if (bot.job === 'complete') { label = 'Done!'; cls = 'done'; pct = 1; }
  else if (bot.job === 'cancelled') { label = 'Cancelled'; cls = 'failed'; }
  else if (bot.job === 'error') { label = `Error${bot.message ? ': ' + bot.message : ''}`; cls = 'failed'; }
  else { label = 'Finished'; cls = 'done'; }

  panel.className = 'job' + (cls ? ' ' + cls : '');
  $('job-state').textContent = label;
  $('job-file').textContent = (bot.file || '').replace(/^.*\//, '').replace(/\.gcode$/i, '');
  const p100 = Math.round(pct * 100);
  $('job-pct').textContent = `${p100}%`;
  $('job-fill').style.width = `${(pct * 100).toFixed(1)}%`;
  $('job-track').setAttribute('aria-valuenow', String(p100));
  $('job-close').hidden = running;
  $('job-elapsed').textContent = `${fmtDuration(bot.elapsed)} elapsed`;
  // Rough estimate from the pace so far (file position, so long dwells skew it a little).
  $('job-left').textContent = running && pct > 0.03 && bot.job === 'printing'
    ? `about ${fmtDuration(bot.elapsed * (1 - pct) / pct)} left`
    : '';
}

// ---------------------------------------------------------------------------
// Live tab: follows the file the bot is printing, wherever it was started from.

const live = { file: '', loading: '', sim: null, mapper: null, lineWidth: null, error: '', lastT: 0 };

function encodePath(p) { return p.split('/').map(encodeURIComponent).join('/'); }

async function loadLiveFile() {
  const file = bot.file;
  if (!file || file === live.file || file === live.loading) return;
  live.loading = file;
  try {
    const r = await fetch(`/server/files/gcodes/${encodePath(file)}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    const text = await r.text();
    if (live.loading !== file) return; // a newer file took over meanwhile
    // Read the settings the exporter wrote into the header, where present
    const mirrorHdr = text.match(/^;\s*mirror:\s*(true|false)/mi);
    const mirror = mirrorHdr ? mirrorHdr[1] === 'true' : state.s.mirror;
    const lwHdr = text.match(/^;\s*lineWidth:\s*([\d.]+)/mi);
    // Shade of each pour group (groups are split by M142), from "color #N" notes
    const groups = text.split(/^M142\b.*$/m);
    const groupShades = groups.map((g, i) => {
      const m = g.match(/color #(\d)/);
      return m ? Math.max(0, Math.min(3, parseInt(m[1], 10) - 1)) : [3, 2, 1, 0][i] ?? 0;
    });
    const mapper = makeMapper(MACHINE, mirror);
    live.sim = simulate(text, { fromBot: mapper.fromBot, groupShades, marks: true });
    live.mapper = mapper;
    live.lineWidth = lwHdr ? parseFloat(lwHdr[1]) : null;
    live.file = file;
    live.error = '';
    live.lastT = 0;
  } catch (err) {
    live.error = `Couldn't load ${file}: ${err.message}`;
    live.file = file; // don't retry every poll; a new file name will
    live.sim = null;
  } finally {
    if (live.loading === file) live.loading = '';
    liveHint();
    render();
  }
}

// Where on the file's timeline the bot is right now.
function liveTime() {
  const sim = live.sim;
  if (!sim) return 0;
  const running = bot.klippy === 'ready' && (bot.job === 'printing' || bot.job === 'paused');
  // Klipper forgets the file position after a cancel or e-stop: keep how far it got.
  if (!running) return bot.job === 'complete' ? sim.total : Math.max(live.lastT, estimateFromFilePos(sim));
  return (live.lastT = liveTimeRunning(sim));
}

function liveTimeRunning(sim) {
  const est = estimateFromFilePos(sim);
  // Klipper reads a few moves ahead of the motion, so the file position runs a
  // little early. Snap to the move nearest the gantry's real position, looking
  // back up to 20 s of print time from the file-position estimate.
  if (!bot.pos || !live.mapper) return est;
  const p = live.mapper.fromBot(bot.pos[0], bot.pos[1]);
  let best = null, bestD = Infinity;
  for (const s of sim.segs) {
    if (s.t1 < est - 20) continue;
    if (s.t0 > est + 0.5) break;
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
    const len2 = dx * dx + dy * dy;
    const f = len2 ? Math.max(0, Math.min(1, ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / len2)) : 0;
    const d = Math.hypot(s.a[0] + dx * f - p[0], s.a[1] + dy * f - p[1]);
    if (d <= bestD + 0.01) { bestD = d; best = s.t0 + (s.t1 - s.t0) * f; } // ties: the later move
  }
  return best !== null && bestD < 4 ? best : est;
}

function estimateFromFilePos(sim) {
  const m = sim.marks, pos = bot.filePos;
  if (!m.length) return 0;
  let lo = 0, hi = m.length - 1; // last mark with m.pos <= pos
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (m[mid].pos <= pos) lo = mid; else hi = mid - 1; }
  return m[lo].t;
}

function drawLive() {
  const sim = live.sim;
  const lw = live.lineWidth || state.s.lineWidth;
  const t = liveTime();
  if (sim) {
    stage.drawPlayback(sim, sim.total, lw, { alpha: 0.16, nozzle: false }); // still to pour
    stage.drawPlayback(sim, t, lw, { nozzle: false });                    // poured so far
    const running = bot.klippy === 'ready' && (bot.job === 'printing' || bot.job === 'paused');
    if (running && bot.pos && live.mapper) stage.nozzle(live.mapper.fromBot(bot.pos[0], bot.pos[1]), bot.pump);
  }
  const total = sim ? sim.total : 0;
  $('clock').textContent = `${fmtTime(t)} / ${fmtTime(total)}`;
  $('scrub').value = String(total ? Math.round((t / total) * 1000) : 0);
}

function liveHint() {
  if (state.view !== 'live') return;
  let msg;
  if (live.error) msg = live.error;
  else if (!bot.file) msg = 'Nothing has printed yet. Start a print and follow it here.';
  else if (live.loading) msg = 'Loading the print…';
  else {
    const name = bot.file.replace(/^.*\//, '');
    const what = bot.job === 'printing' ? 'Printing' : bot.job === 'paused' ? 'Paused' : bot.job === 'complete' ? 'Finished' : 'Last print';
    msg = `${what}: ${name}. ${viewHints.live}`;
  }
  if ($('view-hint').textContent !== msg) $('view-hint').textContent = msg;
}

function showLiveTab() {
  const b = $('live-tab');
  if (!b.hidden && state.view !== 'live') b.click();
}

function botBlocker() {
  if (bot.klippy === 'offline') return 'The bot is offline';
  if (bot.klippy !== 'ready') return `Klipper isn't ready (${bot.klippy})`;
  if (bot.job === 'printing' || bot.job === 'paused') return `The bot is ${bot.job}`;
  if (!bot.power) return 'The bot is switched off';
  return null;
}

function updateBotButtons() {
  const show = bot.reachable;
  for (const id of ['send-btn', 'print-btn', 'mainsail-link', 'bot-state', 'home-btn', 'estop-btn', 'power-btn']) $(id).hidden = !show;
  if (!show) { for (const id of ['pause-btn', 'cancel-btn', 'restart-btn', 'prime-group']) $(id).hidden = true; return; }
  const haveFile = !!(state.gcode && state.gcode.paths) && !state.dirty;
  const blocker = botBlocker();
  const ready = bot.klippy === 'ready';
  const running = ready && (bot.job === 'printing' || bot.job === 'paused');
  const pct = Math.round(bot.progress * 100);

  const label = $('bot-state');
  label.className = 'bot-state ' + (blocker ? (running ? 'busy' : 'bad') : 'ok');
  if (running) label.textContent = `${bot.job === 'paused' ? 'Paused' : 'Printing'} ${pct}%`;
  else if (bot.klippy === 'offline') label.textContent = 'Bot offline';
  else if (!ready) label.textContent = bot.klippy === 'shutdown' ? 'Bot stopped' : 'Klipper not ready';
  else if (!bot.power) label.textContent = 'Bot off';
  else label.textContent = /x/.test(bot.homed) && /y/.test(bot.homed) ? 'Bot ready' : 'Bot ready (not homed)';

  // Motors and pump have no power while the bot is switched off
  const off = !bot.power;
  const offTip = off ? 'Switch the bot on first (POWER)' : '';
  $('home-btn').disabled = bot.busy || !ready || running || off;
  $('home-btn').title = offTip || 'Home the gantry (G28)';
  $('prime-group').hidden = false;
  $('prime-btn').disabled = bot.busy || !ready || running || off;
  $('prime-btn').title = offTip || 'Dispense batter for a moment to fill the nozzle (the gantry doesn\'t move)';
  $('prime-ms').disabled = bot.busy || !ready || running || off;
  $('pause-btn').hidden = !running;
  $('pause-btn').textContent = bot.job === 'paused' ? 'Resume' : 'Pause';
  $('pause-btn').disabled = bot.busy;
  $('cancel-btn').hidden = !running;
  $('cancel-btn').disabled = bot.busy;
  $('restart-btn').hidden = ready || bot.klippy === 'offline' || bot.klippy === 'startup';
  $('estop-btn').disabled = !ready;
  const pw = $('power-btn');
  pw.classList.toggle('on', bot.power);
  pw.setAttribute('aria-pressed', String(bot.power));
  pw.disabled = bot.busy || !ready || running;
  pw.title = running ? 'Finish or cancel the print first'
    : `${bot.power ? 'On: click to switch the bot off' : 'Off: click to switch the bot on'}. Hold 2 s if the light is wrong.`;

  $('send-btn').disabled = !haveFile || bot.busy || bot.klippy === 'offline';
  $('print-btn').disabled = !haveFile || bot.busy || !!blocker;
  $('print-btn').title = blocker || 'Upload and start pouring now';
}

// Runs one bot action, keeping the buttons locked while it's in flight.
async function botAction(fn) {
  if (bot.busy) return;
  bot.busy = true; updateBotButtons();
  try { await fn(); }
  catch (err) { toast(`Bot: ${err.message}`); }
  finally { bot.busy = false; refreshBot(); }
}

function homeBot() {
  botAction(async () => {
    toast('Homing…');
    // G28 returns once homing has finished
    await botFetch('/printer/gcode/script?script=G28', { method: 'POST' });
    toast('Homed.');
  });
}

function primeBot() {
  const ms = Math.min(5000, Math.max(100, parseInt($('prime-ms').value, 10) || 1000));
  botAction(async () => {
    toast(`Priming for ${ms / 1000} s…`);
    // PRIME_BATTER = M106, wait, M107; returns once the valve has closed again
    await botFetch(`/printer/gcode/script?script=${encodeURIComponent(`PRIME_BATTER MS=${ms}`)}`, { method: 'POST' });
    toast('Primed.');
  });
}

// POWER: each press pulses the bot's soft-power line, which toggles it on/off.
// Klipper remembers the state (bot_power) because nothing on the board senses it.
function powerToggleBot() {
  const turningOff = bot.power;
  if (turningOff && !confirm('Switch the PancakeBot off?\n\nThe batter valve closes first.')) return;
  botAction(async () => {
    toast(turningOff ? 'Switching off…' : 'Switching on…');
    await botFetch('/printer/gcode/script?script=POWER_TOGGLE', { method: 'POST' });
    toast(turningOff ? 'The bot is off.' : 'The bot is on. Home it before printing.');
  });
}

// Hold POWER for 2 s to fix the light without pressing the bot's power button
// (for when the physical button was used and the remembered state is wrong).
function bindPowerButton() {
  const pw = $('power-btn');
  let holdTimer = 0, held = false;
  const cancel = () => { clearTimeout(holdTimer); holdTimer = 0; pw.classList.remove('holding'); };
  pw.addEventListener('pointerdown', (e) => {
    if (pw.disabled || e.button !== 0) return;
    held = false;
    pw.classList.add('holding');
    holdTimer = setTimeout(() => {
      held = true; cancel();
      const now = bot.power ? 'ON' : 'OFF', other = bot.power ? 'OFF' : 'ON';
      if (!confirm(`The light says the bot is ${now}. Mark it as ${other} instead?\n\nThis only fixes the light; nothing is sent to the bot.`)) return;
      botAction(async () => {
        await botFetch(`/printer/gcode/script?script=${encodeURIComponent(`SET_POWER_STATE ON=${bot.power ? 0 : 1}`)}`, { method: 'POST' });
        toast(`Marked as ${other}.`);
      });
    }, 2000);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) pw.addEventListener(ev, cancel);
  pw.addEventListener('click', (e) => {
    if (held) { held = false; e.preventDefault(); return; } // that was a hold, not a click
    powerToggleBot();
  });
}

function pauseResumeBot() {
  const resume = bot.job === 'paused';
  botAction(async () => {
    await botFetch(`/printer/print/${resume ? 'resume' : 'pause'}`, { method: 'POST' });
    toast(resume ? 'Resumed.' : 'Paused. The batter valve is closed.');
  });
}

function cancelBot() {
  if (!confirm('Cancel the print? The valve closes and the gantry parks.')) return;
  botAction(async () => {
    await botFetch('/printer/print/cancel', { method: 'POST' });
    toast('Print cancelled.');
  });
}

async function estopBot() {
  // No confirmation and no busy lock: this has to go out immediately.
  try {
    await botFetch('/printer/emergency_stop', { method: 'POST' });
    toast('Emergency stop sent. Press Restart when it is safe.');
  } catch (err) {
    toast(`E-stop failed: ${err.message}. Switch the bot off at the power switch.`);
  }
  refreshBot();
}

function restartBot() {
  botAction(async () => {
    await botFetch('/printer/firmware_restart', { method: 'POST' });
    toast('Restarting Klipper…');
  });
}

async function sendToBot(startPrint) {
  if (!state.gcode || bot.busy) return;
  if (state.gcode.clamped) {
    toast('Part of the design is off the griddle. Make it smaller or move it before sending.');
    return;
  }
  await refreshBot();
  const blocker = botBlocker();
  if (startPrint && blocker) { toast(`${blocker}, so the print can't start.`); return; }
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`; // local time
  const name = `${baseName()}-${stamp}.gcode`;
  if (startPrint && !confirm(`Start pouring "${name}" on the PancakeBot now?\n\nThe gantry will home and move, and batter will flow. Make sure the griddle is clear.`)) return;

  bot.busy = true; updateBotButtons();
  try {
    const fd = new FormData();
    fd.append('root', 'gcodes');
    fd.append('path', BOT_FOLDER);
    fd.append('print', startPrint ? 'true' : 'false');
    fd.append('file', new Blob([state.gcode.text], { type: 'text/plain' }), name);
    const res = await botFetch('/server/files/upload', { method: 'POST', body: fd });
    if (startPrint) {
      if (res?.print_started) { await refreshBot(); showLiveTab(); }
      toast(res?.print_started ? `Printing ${name}. Pause or cancel with the bot's Start button or in Mainsail.`
                               : `Uploaded ${name}, but the print didn't start. Start it from Mainsail.`);
    } else {
      toast(`Sent ${name} to the bot (folder "${BOT_FOLDER}"). Start it from Mainsail or the bot's Start button.`);
    }
  } catch (err) {
    toast(`Couldn't send to the bot: ${err.message}`);
  } finally {
    bot.busy = false;
    refreshBot();
  }
}

async function copyGcode() {
  if (!state.gcode) return;
  try {
    await navigator.clipboard.writeText(state.gcode.text);
    toast('GCode copied.');
  } catch {
    const pre = $('code-pre');
    pre.textContent = state.gcode.text;
    const r = document.createRange();
    r.selectNodeContents(pre);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    toast('Copy was blocked here. The full file is selected; press Ctrl+C or ⌘C.');
  }
}

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
}

// ---------------------------------------------------------------------------
// Interaction on the griddle

let gesture = null; // {type: 'move' | 'scale' | 'pinch', ...}
const pointers = new Map();

function areaPoint(e) {
  const r = stage.canvas.getBoundingClientRect();
  return stage.toArea(e.clientX - r.left, e.clientY - r.top);
}

function canEdit() {
  return state.planDesign && !state.playing && state.t === 0 && state.view !== 'live';
}

function hitDesign(e) {
  const p = areaPoint(e);
  return { p, hit: state.s.copies === 1 && designRects().some((d) => p[0] >= d.x && p[0] <= d.x + d.w && p[1] >= d.y && p[1] <= d.y + d.h) };
}

/** Corner handle under the pointer: {rect, corner 0..3 clockwise from top-left}. */
function hitHandle(e) {
  if (!canEdit()) return null;
  const r = stage.canvas.getBoundingClientRect();
  const px = e.clientX - r.left, py = e.clientY - r.top;
  const reach = e.pointerType === 'touch' ? 22 : 12;
  for (const d of designRects()) {
    const corners = [[d.x, d.y], [d.x + d.w, d.y], [d.x + d.w, d.y + d.h], [d.x, d.y + d.h]];
    for (let c = 0; c < 4; c++) {
      const [hx, hy] = stage.toPx(corners[c]);
      if (Math.hypot(px - hx, py - hy) <= reach) return { rect: d, corner: c, corners };
    }
  }
  return null;
}

function pinchDistance() {
  const [a, b] = [...pointers.values()];
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function bindStage() {
  const cv = $('griddle');

  cv.addEventListener('pointerdown', (e) => {
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.size === 2 && state.planDesign && !state.playing && state.view !== 'live') {
      gesture = { type: 'pinch', d0: pinchDistance(), w0: state.s.width };
      return;
    }
    if (!canEdit()) return;
    const h = hitHandle(e);
    if (h) {
      const d = h.rect;
      gesture = {
        type: 'scale',
        anchor: h.corners[(h.corner + 2) % 4],
        dir: [h.corner === 1 || h.corner === 2 ? 1 : -1, h.corner >= 2 ? 1 : -1],
        center: [d.x + d.w / 2, d.y + d.h / 2],
      };
    } else {
      const { p, hit } = hitDesign(e);
      if (!hit) return;
      gesture = { type: 'move', off: [p[0] - state.pos[0], p[1] - state.pos[1]] };
      cv.style.cursor = 'grabbing';
    }
    cv.setPointerCapture(e.pointerId);
    e.preventDefault();
    render();
  });

  cv.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (!gesture) {
      const h = hitHandle(e);
      cv.style.cursor = h ? (h.corner % 2 === 0 ? 'nwse-resize' : 'nesw-resize')
        : canEdit() && hitDesign(e).hit ? 'grab' : '';
      return;
    }
    if (gesture.type === 'pinch') {
      if (pointers.size >= 2) setSize(gesture.w0 * (pinchDistance() / gesture.d0), { live: true });
      return;
    }
    const p = areaPoint(e);
    if (gesture.type === 'move') {
      state.pos = [p[0] - gesture.off[0], p[1] - gesture.off[1]];
      clampPos();
      queueRelayout();
      return;
    }
    // scale: from the opposite corner, or from the centre with Alt/Option (and always for copies)
    const fromCenter = e.altKey || state.s.copies > 1;
    const ref = fromCenter ? gesture.center : gesture.anchor;
    const k = fromCenter ? 2 : 1;
    const wN = Math.abs(p[0] - ref[0]) * k, hN = Math.abs(p[1] - ref[1]) * k;
    if (state.lockAspect) {
      const ar = aspect();
      const max = maxWidth();
      const w = Math.round(Math.min(max, Math.max(MIN_W, Math.max(wN, hN / ar))) * 2) / 2;
      state.s.width = w > max ? Math.floor(max * 2) / 2 : w;
    } else {
      state.stretch = Math.max(10, hN) / Math.max(MIN_W, wN);
      state.s.width = Math.round(Math.max(MIN_W, wN) * 2) / 2;
      fitWidth();
    }
    const W = state.s.width, H = W * aspect();
    state.pos = fromCenter ? gesture.center.slice()
      : [gesture.anchor[0] + gesture.dir[0] * W / 2, gesture.anchor[1] + gesture.dir[1] * H / 2];
    clampPos();
    syncControls();
    queueRelayout();
  });

  const end = (e) => {
    pointers.delete(e.pointerId);
    if (!gesture) return;
    if (gesture.type === 'pinch' && pointers.size >= 2) return;
    const g = gesture;
    gesture = null;
    try { cv.releasePointerCapture(e.pointerId); } catch {}
    cv.style.cursor = '';
    saveSettings();
    if (g.type === 'move') relayout();
    else { relayout(); scheduleTrace(0); }
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);

  // Ctrl/⌘ + scroll, and trackpad pinch (which browsers send as ctrl+wheel)
  cv.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey) || !canEdit()) return;
    e.preventDefault();
    // Mouse wheels send ~100 per notch, trackpad pinches a few units: cap each step at ~12%.
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    setSize(state.s.width * Math.exp(-Math.max(-20, Math.min(20, dy)) * 0.006), { live: true });
    saveSettings();
    scheduleTrace(350);
  }, { passive: false });

  // Keyboard: arrows move (Shift = 10 mm), + and - scale by 5%
  cv.addEventListener('keydown', (e) => {
    if (!canEdit()) return;
    const step = e.shiftKey ? 10 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key] && state.s.copies === 1) {
      state.pos = [state.pos[0] + moves[e.key][0], state.pos[1] + moves[e.key][1]];
      clampPos();
      relayout();
      e.preventDefault();
    } else if (e.key === '+' || e.key === '=') {
      setSize(state.s.width * 1.05); e.preventDefault();
    } else if (e.key === '-' || e.key === '_') {
      setSize(state.s.width / 1.05); e.preventDefault();
    }
  });

  // drag & drop
  let depth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { depth++; $('drop').hidden = false; } });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) $('drop').hidden = true; });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    $('drop').hidden = true;
    loadFile(e.dataTransfer?.files?.[0]);
  });
  window.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (item) loadFile(item.getAsFile());
  });
}

// ---------------------------------------------------------------------------
// Boot

const viewHints = {
  pancake: 'Shown as it looks after flipping. Drag the design to move it.',
  paths: 'Solid lines pour batter, dashed lines are travel, dots are where the pump starts.',
  image: 'How the picture was split into batter shades.',
  live: 'The bot\'s current print: poured batter in colour, the rest faint. The crosshair is the nozzle (red while pouring).',
};

let histo;
function boot() {
  stage = new Stage($('griddle'), MACHINE);
  histo = new Histogram($('histo'), $('histo-canvas'), (cuts) => {
    state.thresholds = cuts;
    scheduleTrace(0);
  });
  buildControls();
  syncControls();
  bindStage();

  $('open-btn').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
  $('sample-btn').addEventListener('click', loadSample);
  $('export-btn').addEventListener('click', exportGcode);
  $('send-btn').addEventListener('click', () => sendToBot(false));
  $('print-btn').addEventListener('click', () => sendToBot(true));
  $('home-btn').addEventListener('click', homeBot);
  $('prime-btn').addEventListener('click', primeBot);
  try { // remember the chosen prime time
    const saved = localStorage.getItem('batterline.primeMs');
    if (saved && [...$('prime-ms').options].some((o) => o.value === saved)) $('prime-ms').value = saved;
  } catch { /* storage unavailable */ }
  $('prime-ms').addEventListener('change', () => { try { localStorage.setItem('batterline.primeMs', $('prime-ms').value); } catch { /* ignore */ } });
  $('pause-btn').addEventListener('click', pauseResumeBot);
  $('cancel-btn').addEventListener('click', cancelBot);
  $('estop-btn').addEventListener('click', estopBot);
  $('restart-btn').addEventListener('click', restartBot);
  bindPowerButton();
  startBotPolling();
  $('copy-btn').addEventListener('click', copyGcode);
  $('rotate-btn').addEventListener('click', () => {
    if (!state.img) return;
    state.rotation = (state.rotation + 1) % 4;
    if (state.stretch) state.stretch = 1 / state.stretch;
    fitWidth(); clampPos(); syncControls(); scheduleTrace(0);
  });
  $('dim-w').addEventListener('change', () => {
    const w = parseFloat($('dim-w').value);
    if (!state.img || !(w > 0)) { syncControls(); return; }
    if (state.lockAspect) setSize(w);
    else setStretch(w, state.s.width * aspect());
  });
  $('dim-h').addEventListener('change', () => {
    const h = parseFloat($('dim-h').value);
    if (!state.img || !(h > 0)) { syncControls(); return; }
    if (state.lockAspect) setSize(h / aspect());
    else setStretch(state.s.width, h);
  });
  $('lock-btn').addEventListener('click', () => {
    state.lockAspect = !state.lockAspect;
    syncControls();
    toast(state.lockAspect ? 'Proportions locked.' : 'Proportions unlocked: corners and the W/H boxes now stretch.');
  });
  $('shrink-btn').addEventListener('click', () => setSize(state.s.width / 1.1));
  $('grow-btn').addEventListener('click', () => setSize(state.s.width * 1.1));
  $('fit-btn').addEventListener('click', () => {
    if (!state.img) return;
    // Largest size whose batter footprint (the base circle, if chosen) fits, centred.
    const W = Math.floor(maxWidth() * 2) / 2;
    const f = footprint(W);
    state.pos = [AREA.w / 2 - f.dx, AREA.h / 2 - f.dy];
    setSize(W);
    if (state.s.base === 'circle') toast(`Sized so the ${Math.round(f.w)} mm base circle fits the griddle.`);
  });
  $('unstretch-btn').addEventListener('click', () => {
    state.stretch = null;
    fitWidth();
    setSize(state.s.width);
  });
  $('auto-btn').addEventListener('click', () => { state.thresholds = null; scheduleTrace(0); });
  for (const b of $('shades-seg').querySelectorAll('button')) {
    b.addEventListener('click', () => {
      state.s.shades = +b.dataset.v;
      state.thresholds = null;
      saveSettings(); syncControls(); scheduleTrace(0);
    });
  }
  $('reset-btn').addEventListener('click', () => {
    const keep = { width: state.s.width, copies: state.s.copies };
    state.s = { ...DEFAULTS, ...keep };
    saveSettings(); fitWidth(); syncControls(); scheduleTrace(0);
    toast('Settings reset to defaults.');
  });
  for (const b of document.querySelectorAll('[data-view]')) {
    b.addEventListener('click', () => {
      state.view = b.dataset.view;
      for (const o of document.querySelectorAll('[data-view]')) o.setAttribute('aria-pressed', String(o === b));
      if (state.t > 0 || state.playing) { state.t = 0; setPlaying(false); }
      const isLive = state.view === 'live';
      $('play').disabled = isLive;
      $('scrub').disabled = isLive;
      $('view-hint').textContent = viewHints[state.view];
      if (isLive) { liveHint(); loadLiveFile(); }
      render();
    });
  }
  $('play').addEventListener('click', () => setPlaying(!state.playing));
  $('scrub').addEventListener('input', () => {
    if (!state.sim) return;
    state.t = (parseFloat($('scrub').value) / 1000) * state.sim.total;
    if (!state.playing) $('view-hint').textContent = state.t > 0 ? 'Print playback, seen from the griddle side (how it looks once flipped). Rewind to zero to go back.' : viewHints[state.view];
    render();
  });

  const ro = new ResizeObserver(() => { stage.resize(); render(); histo.draw(); });
  ro.observe($('plate'));
  ro.observe($('histo'));
  stage.resize();

  initWorker();
  loadSample();
}

boot();
