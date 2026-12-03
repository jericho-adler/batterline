// Reads PancakeBot GCode back into a timeline, so the preview shows what the
// exported file will actually do (and gives an honest time estimate).

// With marks: true it also records, per line, the byte offset where the line
// starts and the timeline time at that point ({pos, t}), so a printer's file
// position can be turned back into a place on the timeline.
export function simulate(text, { fromBot, startFeed = 3000, groupShades = [3, 2, 1, 0], marks: wantMarks = false } = {}) {
  let x = 0, y = 0, feed = startFeed, pump = false, residual = false, t = 0;
  let pours = 0, changes = 0, pourLen = 0, travelLen = 0;
  const segs = [];   // {t0, t1, a:[x,y], b:[x,y], flow}
  const dwells = []; // {t0, t1, p:[x,y], flow}
  const changesAt = [];
  const marks = [];  // {pos, t}
  let pos = 0;
  const P = (bx, by) => (fromBot ? fromBot(bx, by) : [bx, by]);

  const moveTo = (nx, ny) => {
    const d = Math.hypot(nx - x, ny - y);
    if (d > 0) {
      const dt = d / (feed / 60);
      const flow = pump || residual;
      segs.push({ t0: t, t1: t + dt, a: P(x, y), b: P(nx, ny), flow, shade: groupShades[changes] ?? 0 });
      if (flow) pourLen += d; else travelLen += d;
      t += dt;
    }
    x = nx; y = ny;
  };

  for (const raw of text.split('\n')) {
    if (wantMarks) marks.push({ pos, t });
    pos += raw.length + 1; // G-code is ASCII, so characters = bytes
    const line = raw.split(';')[0].trim().toUpperCase();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const cmd = parts[0];
    const arg = {};
    for (const p of parts.slice(1)) arg[p[0]] = parseFloat(p.slice(1));
    switch (cmd) {
      case 'G0': case 'G00': case 'G1': case 'G01':
        if (!Number.isNaN(arg.F) && arg.F > 0) feed = arg.F;
        if ('X' in arg || 'Y' in arg) moveTo('X' in arg ? arg.X : x, 'Y' in arg ? arg.Y : y);
        break;
      case 'G28':
        moveTo('X' in arg ? arg.X : 0, 'Y' in arg ? arg.Y : 0);
        break;
      case 'G4': case 'G04': {
        const dt = (arg.P || 0) / 1000;
        dwells.push({ t0: t, t1: t + dt, p: P(x, y), flow: pump, shade: groupShades[changes] ?? 0 });
        t += dt;
        residual = false;
        break;
      }
      case 'M106': pump = true; pours++; break;
      case 'M107': if (pump) residual = true; pump = false; break;
      case 'M142': changes++; changesAt.push(t); break;
    }
  }
  return { segs, dwells, changesAt, total: t, pours, changes, pourLen, travelLen, marks };
}
