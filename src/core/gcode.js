// PancakeBot GCode, in the same dialect PancakePainter 1.4 writes, so files
// behave on the bot exactly like the ones it already knows:
//
//   W1 X.. Y.. L.. T..  workspace       G21 mm units
//   G1 F..              set speed       G00 X.. Y.. move
//   M106 / M107         pump on / off   G4 P..      dwell (ms)
//   G28 X0 Y0           home            M84         motors off
//   M142                shade change
//
// Coordinates come in as millimetres in the printable area (0,0 top-left as
// seen in the editor) and are mapped to bot space like PancakePainter's
// reMap(): bot X runs the other way unless the export is mirrored (the
// default, so the pancake reads correctly once flipped).

import { polylineLength, pointAtLength, dist } from './geom.js';

export const SHADE_NAMES = ['Light', 'Medium', 'Medium dark', 'Dark'];

export const DEFAULT_MACHINE = {
  botSpeedMax: 6600, // mm/min, PancakeBot's real-world maximum
  griddle: { w: 507.5, h: 267.7 },
  area: { w: 443, h: 210, left: 36.22, top: 34.77, xOffset: 42 },
};

export function printArea(m = DEFAULT_MACHINE) {
  return { x: m.area.xOffset, t: 0, l: m.area.w + m.area.xOffset, y: m.area.h };
}

const r3 = (v) => Math.round(v * 1000) / 1000;

export function makeMapper(machine, mirror) {
  const pa = printArea(machine);
  const W = machine.area.w, H = machine.area.h;
  const xlo = Math.min(pa.x, pa.l), xhi = Math.max(pa.x, pa.l);
  let clamped = 0;
  const toBot = ([x, y]) => {
    let bx = mirror ? pa.x + (x / W) * (pa.l - pa.x) : pa.l - (x / W) * (pa.l - pa.x);
    let by = pa.t + (y / H) * (pa.y - pa.t);
    if (bx < xlo || bx > xhi || by < pa.t || by > pa.y) {
      clamped++;
      bx = Math.min(xhi, Math.max(xlo, bx));
      by = Math.min(pa.y, Math.max(pa.t, by));
    }
    return { x: r3(bx), y: r3(by) };
  };
  const fromBot = (bx, by) => [
    mirror ? ((bx - pa.x) / (pa.l - pa.x)) * W : ((pa.l - bx) / (pa.l - pa.x)) * W,
    ((by - pa.t) / (pa.y - pa.t)) * H,
  ];
  return { toBot, fromBot, clampedCount: () => clamped };
}

function gc(name, v) {
  switch (name) {
    case 'units': return 'G21 ;Set units to MM';
    case 'home': return 'G00 X1 Y1 ;Help homing\nG28 X0 Y0 ;Home All Axis';
    case 'move': return `G00 X${v.x} Y${v.y}`;
    case 'speed': return `G1 F${v} ;Set Speed`;
    case 'pumpon': return 'M106 ;Pump on';
    case 'pumpoff': return 'M107 ;Pump off';
    case 'change': return 'M142 ;Bottle change';
    case 'note': return `;${v}`;
    case 'wait': return `G4 P${v} ;Pause for ${v} milliseconds`;
    case 'workspace': return `W1 X${v.x} Y${v.y} L${v.l} T${v.t} ;Define Workspace of this file`;
    case 'off': return 'M84 ;Motors off';
  }
  return '';
}

/**
 * @param ordered  [{shade, paths: [[ [x,y], ... ], ...]}] darkest first
 * @param o        export options (see DEFAULTS in app settings)
 */
export function toGcode(ordered, o) {
  const machine = o.machine || DEFAULT_MACHINE;
  const map = makeMapper(machine, o.mirror);
  const speed = (pct) => Math.round((pct / 100) * machine.botSpeedMax);
  const lines = [];
  const emit = (...xs) => { for (const x of xs) lines.push(x); };
  const pa = printArea(machine);

  emit(
    gc('note', `${o.appName || 'Batterline'} v${o.version || '1.0.0'} GCODE header start`),
    gc('note', `Originally generated @ ${o.date || new Date().toString()}`),
    gc('note', 'Settings used to generate this file:'),
    gc('note', '----------------------------------------'),
    gc('note', `botSpeed: ${speed(o.speed)}`),
    gc('note', `lineWidth: ${o.lineWidth}mm`),
    gc('note', `lineEndPreShutoff: ${o.preShutoff}mm`),
    gc('note', `startWait: ${o.startWait}`),
    gc('note', `endWait: ${o.endWait}`),
    gc('note', `shadeChangeWait: ${o.shadeChangeWait}`),
    gc('note', `fillPattern: ${o.fillPattern || 'rings'}`),
    gc('note', `mirror: ${o.mirror ? 'true' : 'false'}`),
    gc('note', `useColorSpeed: ${o.useColorSpeed ? 'true' : 'false'}`),
    gc('note', `botColorSpeed: ${o.colorSpeeds.map(speed).join(',')}`),
    gc('note', '----------------------------------------'),
    gc('workspace', pa),
    gc('units'),
    gc('speed', speed(o.speed)),
    gc('pumpoff'),
    gc('wait', 1000),
    gc('off'),
    gc('home'),
    gc('note', `${o.appName || 'Batterline'} header complete`),
  );

  const total = ordered.reduce((a, g) => a + g.paths.length, 0);
  let n = 0, lastShade = null;
  ordered.forEach((group, gi) => {
    for (const path of group.paths) {
      if (o.useColorSpeed && lastShade !== group.shade) {
        emit(gc('note', 'Shade specific speed change:'), gc('speed', speed(o.colorSpeeds[group.shade])));
        lastShade = group.shade;
      }
      n++;
      const len = polylineLength(path);
      // Same wording as PancakePainter, so tools that group strokes by "color #N" read the shades.
      emit(gc('note', `Starting stroke path #${n}/${total}, segments: ${path.length}, length: ${Math.round(len)}, color #${group.shade + 1}`));
      renderPath(path, len, o, map, emit);
      emit(gc('note', `Completed path #${n}/${total} on color #${group.shade + 1}`));
    }
    const nextGroup = ordered[gi + 1];
    if (nextGroup) {
      emit(
        gc('note', `Switching Color to: ${SHADE_NAMES[nextGroup.shade]}`),
        gc('wait', 1000),
        gc('home'),
        gc('off'),
        gc('change'),
        gc('wait', Math.round(o.shadeChangeWait * 1000)),
      );
    }
  });

  emit(
    gc('note', `${o.appName || 'Batterline'} Footer Start`),
    gc('wait', 1000),
    gc('home'),
    gc('off'),
    gc('note', `${o.appName || 'Batterline'} Footer Complete`),
  );

  return { text: lines.join('\n') + '\n', clamped: map.clampedCount(), paths: total };
}

// Mirrors PancakePainter's renderPath(): pump on at the first point, wait for
// flow, and switch the pump off `preShutoff` mm before the end so the batter
// still in the line finishes the stroke instead of puddling.
function renderPath(path, len, o, map, emit) {
  const shutAt = Math.max(0, Math.min(len, len - o.preShutoff));
  let pumpOff = false;
  let acc = 0;
  for (let i = 0; i < path.length; i++) {
    if (i > 0) acc += dist(path[i - 1], path[i]);
    if (i > 0 && acc > shutAt && !pumpOff) {
      pumpOff = true;
      if (shutAt > 0) {
        emit(
          gc('note', 'Nearing path end, moving to preshutoff position'),
          gc('move', map.toBot(pointAtLength(path, shutAt))),
          gc('pumpoff'),
        );
      }
    }
    emit(gc('move', map.toBot(path[i])));
    if (i === 0) {
      emit(gc('pumpon'), gc('wait', o.startWait));
      if (len <= o.preShutoff && !pumpOff) {
        pumpOff = true;
        emit(gc('note', 'Very short path, early shutoff without move'), gc('pumpoff'));
      }
    }
    if (i === path.length - 1 && i > 0) emit(gc('wait', o.endWait));
  }
  // PancakePainter could leave the pump running when pre-shutoff was 0.
  if (!pumpOff) emit(gc('pumpoff'));
  if (path.length === 1) emit(gc('wait', o.endWait));
}
