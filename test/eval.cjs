// Score tracing variants on the teddy and other pictures across sizes, shade
// counts and smoothing. Needs the folder served on :8765 and Playwright.
//   python3 -m http.server 8765 &
//   node test/eval.cjs '<variants json>' out-dir [images]
// variants json: {"name": {settings overrides}, ...}
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const variants = JSON.parse(process.argv[2] || '{"default":{}}');
const outDir = process.argv[3] || 'test/out/eval';
const images = (process.argv[4] || 'teddy,private/emblem.png').split(',');
const wantImages = process.env.IMAGES !== '0';
const EXTRA = JSON.parse(process.env.EXTRA || '{}'); // settings added to every case, e.g. {"base":"fill"}

const CASES = [];
for (const img of images) {
  if (img === 'teddy') {
    for (const width of [70, 100, 131, 160, 200]) for (const smoothing of [0, 0.3, 1]) {
      CASES.push({ id: `teddy-${width}-s3-sm${smoothing}`, image: 'teddy', width, settings: { shades: 3, smoothing } });
    }
  } else {
    const tag = path.basename(img).replace(/\.\w+$/, '');
    for (const width of [200, 258, 300, 372]) for (const shades of [1, 3]) for (const smoothing of [0, 0.3, 1]) {
      CASES.push({ id: `${tag}-${width}-s${shades}-sm${smoothing}`, image: img, width, settings: { shades, smoothing } });
    }
  }
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const b = await chromium.launch();
  const p = await b.newPage();
  p.on('pageerror', (e) => console.error('PAGEERROR', e.message));
  await p.goto('http://localhost:8765/index.html');
  await p.evaluate(async () => { window.__eval = await import('/test/eval-browser.mjs'); });
  const all = {};
  for (const [name, over] of Object.entries(variants)) {
    all[name] = {};
    for (const c of CASES) {
      const r = await p.evaluate(async ({ c, over, wantImages, EXTRA }) => window.__eval.runCase({ ...c, settings: { ...c.settings, ...EXTRA, ...over }, wantImages }), { c, over, wantImages, EXTRA });
      all[name][c.id] = r.metrics;
      if (wantImages) {
        const save = (d, f) => fs.writeFileSync(path.join(outDir, f), Buffer.from(d.split(',')[1], 'base64'));
        if (r.target && !fs.existsSync(path.join(outDir, `target-${c.id}.png`))) save(r.target, `target-${c.id}.png`);
        save(r.result, `${name}-${c.id}.png`);
      }
      process.stdout.write('.');
    }
    process.stdout.write(` ${name}\n`);
  }
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(all, null, 1));
  // summary
  const groups = (id) => id.split('-')[0];
  const names = Object.keys(all);
  console.log('\nvariant        set     recall  worstRecall  stray%  worstStray%  missed%  worstMissed%  pours  batter(m)  baseGap%  worstBaseGap%');
  for (const name of names) {
    const byImg = {};
    for (const [id, m] of Object.entries(all[name])) (byImg[groups(id)] ||= []).push(m);
    for (const [g, ms] of Object.entries(byImg)) {
      const avg = (k) => ms.reduce((a, m) => a + m[k], 0) / ms.length;
      const lo = (k) => Math.min(...ms.map((m) => m[k])), hi = (k) => Math.max(...ms.map((m) => m[k]));
      console.log(`${name.padEnd(14)} ${g.padEnd(7)} ${(100 * avg('recall')).toFixed(1).padStart(6)}  ${(100 * lo('recall')).toFixed(1).padStart(11)}  ${(100 * avg('stray')).toFixed(2).padStart(6)}  ${(100 * hi('stray')).toFixed(2).padStart(11)}  ${(100 * avg('missed')).toFixed(2).padStart(7)}  ${(100 * hi('missed')).toFixed(2).padStart(12)}  ${avg('pours').toFixed(0).padStart(5)}  ${(avg('batter') / 1000).toFixed(2).padStart(9)}  ${(100 * avg('baseGap')).toFixed(3).padStart(8)}  ${(100 * hi('baseGap')).toFixed(3).padStart(13)}`);
    }
  }
  await b.close();
})();
