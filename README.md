<p align="center">
  <img src="img/icon.svg" alt="Batterline logo" width="160" height="160">
</p>

<h1 align="center">Batterline</h1>

<p align="center">
  Design a pancake from any picture and pour it on a <b>PancakeBot</b>, from one app.
</p>

> [!NOTE]
> **This project is entirely vibe coded with [Claude](https://claude.ai).** Every line
> of code, config and documentation here was written by Claude (Claude Code)
> from plain-language requests, then tried out on a real PancakeBot. Don't hate me, I can't code :(

<p align="center">
  <img src="docs/screenshots/main.png" alt="Batterline with the teddy sample traced, bot controls along the top" width="900">
</p>

This repo is Batterline (picture → PancakeBot G-code, in the browser) plus
everything needed to drive a PancakeBot with [Klipper](https://www.klipper3d.org/):

- **Bot controls in Batterline:** Power (lit when on), Home, Prime, Print now,
  Send to bot, Pause / Resume, Cancel, E-stop and Restart, through Klipper's
  Moonraker API.
- **Progress bar** and a **Live** tab that follows the print as it pours: batter
  so far in colour, the rest faint, the nozzle's real position as a crosshair.
- **Faster fills:** zigzag by default, adjustable line spacing, small leftover gaps
  skipped, and a base pancake that only fills where the griddle shows.
- **Klipper firmware** prebuilt for the PancakeBot board, with a flash script that
  backs up the stock firmware first.
- **Host setup:** one install script for Klipper, Moonraker, nginx and a
  desktop app launcher.

**→ Start with [INSTALL.md](INSTALL.md).**

## Screenshots

**Live tab during a print.** The progress bar shows time elapsed and left; on the
griddle, poured batter is in colour, the rest faint, and the red crosshair is the
nozzle (red while pouring).

<p align="center">
  <img src="docs/screenshots/live.png" alt="Live tab at 57%, with progress bar and the nozzle crosshair on the teddy" width="900">
</p>

**Toolpaths.** Solid lines pour batter, dashed lines are travel, dots are where
the pump starts. Fills are zigzag by default.

<p align="center">
  <img src="docs/screenshots/toolpaths.png" alt="Toolpaths view of the teddy with zigzag fills" width="900">
</p>

| Folder | |
|---|---|
| `index.html`, `src/`, `img/` | Batterline web app (no build step) |
| `host/install.sh` | sets up the computer |
| `host/flash-firmware.sh`, `host/firmware/` | Klipper firmware for the bot |
| `host/klipper/` | PancakeBot Klipper config and LCD/button module |
| `host/nginx/`, `host/systemd/`, `host/desktop/` | web server, services, app launcher |
| `test/` | Batterline tests |

### Credits and licences

- Batterline is a from-scratch rewrite of [PancakePainter](https://github.com/PancakeBot/PancakePainter)'s
  image-to-pancake path, Apache-2.0 (`LICENSE`). Clipper is under the Boost licence.
- The Klipper config and `pancakebot_console.py` in `host/klipper/` come from a
  Klipper port of the [PancakeBot firmware](https://github.com/PancakeBot/PancakeBot-firmware),
  GPLv3 (`host/klipper/LICENSE`), with power-state macros added here.
- The firmware in `host/firmware/` is [Klipper](https://github.com/Klipper3d/klipper), GPLv3, built unmodified.

Not affiliated with PancakeBot. Hardware behaviour was checked on one bot;
run the first checks in INSTALL.md before pouring batter.

---

## How Batterline works

Turn pictures into PancakeBot GCode. This is a from-scratch rewrite of the image-to-pancake path in [PancakePainter](https://github.com/PancakeBot/PancakePainter). It runs in any modern browser, with no Electron, no native `autotrace` binary and no build step.

The exported GCode uses PancakePainter 1.4's commands and coordinate mapping, so the bot reads it the same way:

| Command | Meaning |
|---|---|
| `W1 X42 Y210 L485 T0` | workspace (printable area 443 × 210 mm) |
| `G21`, `G1 F…` | mm units, speed (percent of 6600 mm/min) |
| `G00 X… Y…` | moves |
| `M106` / `M107` | pump on / off |
| `G4 P…` | dwell in ms (wait for flow, end-of-line dwell, shade change) |
| `G28 X0 Y0`, `M84`, `M142` | home, motors off, shade change |

Shades are poured darkest first, because the batter that hits the griddle first cooks longest. The pump shuts off a set distance before each line ends (1 mm by default, as in PancakeBot's own files) so the batter still in the line finishes the stroke. Exports are mirrored by default so the pancake reads correctly once flipped.

## Running it

ES modules don't load from `file://`, so serve the folder:

```
python3 -m http.server 8000
# then open http://localhost:8000
```

Any static host works the same way (GitHub Pages, Netlify, a school web server).

## How a picture becomes a pancake

1. **Tone.** The picture is rasterised at about 4 px/mm at its real size on the griddle. Brightness, contrast, smoothing and invert are applied, and transparent pixels count as background. Smoothing only averages the picture's own pixels (transparent areas don't wash edges out), and it can never erase something that's inked in the original.
2. **Shades.** Multi-level Otsu splits the tones into 1–4 batter shades. If the picture has no transparent background, one extra class holds the lightest tones (paper), which get no batter. Tones less than 20 levels apart stay one shade, so a black-and-white logo traces the same whether you ask for 1 shade or 4 (the spare shades come out empty and the app says so). The cuts can be dragged on the histogram. Soft, anti-aliased edges (the grey fringe around black shapes) are folded back into the shapes they belong to, so they don't pour as rims of their own; this only ever changes a pixel's shade, never removes batter.
3. **Thick vs thin.** For each shade, a morphological opening separates areas to fill from strokes up to about 1.2 batter lines wide, which a single pass covers once the batter spreads. Line art stretches that to about 2 line widths.
4. **Fills.** Thick areas are traced with marching squares, smoothed, and turned into polygons with holes (Clipper). They're then filled with concentric rings 0.9 line widths apart (a little overlap closes the gaps that open where rings curve apart), starting half a line in from the edge. Each ring links to the next one inward when the hop stays inside the shape, so a region usually pours in one go. Zigzag hatching is the other option.
5. **Thin details.** Found shade by shade from the picture before smoothing, so a hairline that smoothing washed between two shades is still one continuous line in its own shade. They're skeletonised (Zhang–Suen) and poured as single centerlines. Short side branches are trimmed only when they're shorter than the stroke is thick where they join, so real arms (the bars of an F or E) survive. Small solid blobs pour as a dot.
6. **Rest pass.** The rings are rasterised, and any leftover gap wider than about a quarter of a line gets a centerline.
7. **Base pancake** (optional), light batter poured last, over everything already down. Fill pours the design's own shape solid with no border, so no gap between pours is left showing griddle. Outline adds a margin all round, and Circle pours a circle around the design. That's what makes line art into one pancake you can flip. Every base uses the same tight rings and gap-filling pass as the design, and the scoring harness measures no gaps inside any of them. Outline can also pour only into the gaps around the filled shapes (untick "Solid outline"), which uses less batter but needs more pump starts.
8. **Routing.** Each shade's lines and fills become one network and are poured as Euler trails, so the pump stays on through junctions. Pieces that don't quite meet are joined by short hops (up to 3 line widths) that may only cross batter of the same shade, small rings hang off their neighbours, and short stretches are re-poured where that saves a pump start. On the test pictures this cuts pump starts by half or more for 1–2% more batter (teddy 31 → 16 pours, the emblem 34 → 10).
9. **Order.** Pours go by shade (dark → light), nearest-next, and pours whose ends nearly touch are merged.
10. **GCode and simulation.** The preview's playback and time estimate come from parsing the exported GCode back, not from the internal paths.

## Scaling

Drag a corner handle on the griddle to scale. Hold Alt/Option to scale from the centre. You can also pinch on a touch screen, use Ctrl/⌘ + scroll (or a trackpad pinch), use +/- with the griddle focused, or type a width or height. With the lock open, corners and the W/H boxes stretch width and height separately; "Restore proportions" undoes a stretch. Sizing limits, Fit to griddle, dragging and copy layout all work from the batter's footprint, not just the picture's rectangle. With the Circle base the footprint is the circle, so Fit makes the circle as large as the drawable area allows. While you drag, the preview scales the existing trace. The real re-trace at the new size runs when you let go, and Export stays disabled until it lands.

## Code map

```
index.html            page and styles
src/app.js            UI glue, settings, export
src/worker.js         runs tracing off the main thread
src/core/raster.js    tone, histogram, Otsu cuts, distance transform, morphology
src/core/contours.js  marching squares
src/core/skeleton.js  thinning and centerline tracing
src/core/geom.js      Clipper helpers, simplification, polyline utilities
src/core/fill.js      ring and zigzag fills
src/core/plan.js      the pipeline
src/core/route.js     joins pieces into as few pours as possible
src/core/order.js     copies layout and pour order
src/core/gcode.js     PancakeBot GCode writer
src/core/sim.js       GCode reader for preview and timing
src/core/zip.js       tiny zip writer (used where only .zip downloads are allowed)
src/ui/               griddle renderer, histogram
src/vendor/clipper.js Clipper 6.4.2 (Angus Johnson, Boost licence)
test/                 node test/core.test.mjs, node test/coverage.mjs
```

## Tests

### Scoring harness

`test/eval.cjs` pours pictures across sizes, shade counts and smoothing levels and scores each result against the picture: how much of every shape's centre line gets batter of the right shade (feature recall), batter that lands where that shade isn't (stray), area left unpoured (missed), pour count and batter used. The defaults in `src/core/plan.js` were picked with it. Serve the folder on port 8765, then:

```
node test/eval.cjs '{"mine":{"ringSpacing":0.9}}' test/out/eval teddy,fixtures/rocket-lineart.svg
```

Any setting can be overridden per variant, so you can compare several in one run. Result images land in the output folder.

### Unit tests

No install needed (Clipper is vendored). With Node 18 or newer:

```
node test/core.test.mjs
node test/coverage.mjs
```

`core.test.mjs` checks contours, skeletons, auto cuts, pour order, the GCode header against PancakePainter's, pump on/off balance, coordinate ranges, mirroring, pre-shutoff placement and the simulator. `coverage.mjs` measures how much of a 4-shade gradient the poured lines leave uncovered (about 0.3% with rings).

## Things to tune on your bot

The pour timings match the files PancakeBot publishes for its own designs (their holiday set: 782 ms wait for flow, 493 ms dwell at the line end, pump off 1 mm before the end, 30 s between shades). Check these against a real pour:

- **Batter line width** (3.2 mm): sets ring spacing. If fills come out lumpy with gaps, lower it; if they flood, raise it.
- **Pump off before end** (1 mm): raise it if line ends puddle, lower it if lines stop short.
- **Wait for flow** (782 ms) and **Dwell at line end** (493 ms).
- **Wait between shades** (30 s): longer makes more contrast between shades.

Saved settings that still had the old defaults (6 mm, 15 mm, 350 ms, 250 ms, 15 s) move to these automatically; values you changed by hand stay.

The machine geometry (443 × 210 mm drawable area, X offset 42 mm, 6600 mm/min top speed) lives in `DEFAULT_MACHINE` in `src/core/gcode.js`.

## Licence

Apache-2.0, matching PancakePainter. Clipper is under the Boost Software Licence (see the header in `src/vendor/clipper.js`).
