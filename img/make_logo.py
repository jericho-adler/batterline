"""Generates the PancakeBot logo: a golden pancake with a batter spiral poured
from a nozzle. Writes the app icon (on a rounded tile) and a tile-less mark."""
import math, sys, os

out_dir = sys.argv[1]
CX, CY = 256, 292          # pancake centre
R = 172                    # pancake radius

# Batter spiral: Archimedean, from the centre outwards, ending at the top
# right of the pancake, where the nozzle is pouring it.
turns = 2.0
r_end = 118
end_ang = math.radians(-62)
start_ang = end_ang - turns * 2 * math.pi
pts = []
N = 260
for i in range(N + 1):
    t = i / N
    a = start_ang + t * turns * 2 * math.pi
    r = 8 + t * (r_end - 8)
    # slight perspective squash so it reads as lying on the pancake
    pts.append((CX + r * math.cos(a), CY + r * math.sin(a) * 0.93))
end = pts[-1]
spiral = "M" + " L".join(f"{x:.1f} {y:.1f}" for x, y in pts)

# Dispenser nozzle hanging straight above the end of the line
tipx, tipy = end[0], end[1] - 26
neck_w, body_w = 12, 38
top = tipy - 120                       # keep the nozzle inside the icon tile
nozzle = (
    f"M{tipx - body_w:.1f} {top:.1f} "                             # top left
    f"L{tipx + body_w:.1f} {top:.1f} "                             # top right
    f"L{tipx + body_w:.1f} {tipy - 70:.1f} "                       # shoulder
    f"Q{tipx + body_w:.1f} {tipy - 50:.1f} {tipx + neck_w:.1f} {tipy - 38:.1f} "
    f"L{tipx + 5:.1f} {tipy:.1f} L{tipx - 5:.1f} {tipy:.1f} "      # tip
    f"L{tipx - neck_w:.1f} {tipy - 38:.1f} "
    f"Q{tipx - body_w:.1f} {tipy - 50:.1f} {tipx - body_w:.1f} {tipy - 70:.1f} Z"
)
nozzle_band = (f"M{tipx - body_w:.1f} {top + 22:.1f} L{tipx + body_w:.1f} {top + 22:.1f} "
               f"L{tipx + body_w:.1f} {top + 38:.1f} L{tipx - body_w:.1f} {top + 38:.1f} Z")
# short vertical stream from the tip down onto the line end
stream = f"M{tipx:.1f} {tipy:.1f} L{end[0]:.1f} {end[1]:.1f}"

defs = f"""
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3a2416"/>
      <stop offset="1" stop-color="#1f130b"/>
    </linearGradient>
    <radialGradient id="cake" cx="0.42" cy="0.36" r="0.75">
      <stop offset="0" stop-color="#ffd98f"/>
      <stop offset="0.55" stop-color="#f0b056"/>
      <stop offset="1" stop-color="#cf7f28"/>
    </radialGradient>
    <linearGradient id="steel" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#c9d1d6"/>
      <stop offset="0.5" stop-color="#f4f7f8"/>
      <stop offset="1" stop-color="#98a3aa"/>
    </linearGradient>
  </defs>"""

pancake = f"""
  <ellipse cx="{CX}" cy="{CY + 16}" rx="{R + 6}" ry="{R * 0.93 + 6}" fill="#000" opacity="0.28"/>
  <ellipse cx="{CX}" cy="{CY + 9}" rx="{R}" ry="{R * 0.93}" fill="#a85f1c"/>
  <ellipse cx="{CX}" cy="{CY}" rx="{R}" ry="{R * 0.93}" fill="url(#cake)"/>
  <ellipse cx="{CX}" cy="{CY}" rx="{R - 9}" ry="{R * 0.93 - 9}" fill="none" stroke="#e39a45" stroke-width="5" opacity="0.6"/>
  <path d="{spiral}" fill="none" stroke="#6a3310" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="{stream}" fill="none" stroke="#6a3310" stroke-width="11" stroke-linecap="round"/>
  <path d="{nozzle}" fill="url(#steel)" stroke="#59646b" stroke-width="6" stroke-linejoin="round"/>
  <path d="{nozzle_band}" fill="#e3893a"/>"""

icon = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">{defs}
  <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#tile)"/>
  <rect x="16" y="16" width="480" height="480" rx="112" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="4"/>{pancake}
</svg>
"""
mark = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="64 40 400 440">{defs}{pancake}
</svg>
"""
os.makedirs(out_dir, exist_ok=True)
open(os.path.join(out_dir, "pancakebot-icon.svg"), "w").write(icon)
open(os.path.join(out_dir, "pancakebot-mark.svg"), "w").write(mark)
print("spiral end", [round(v) for v in end], "nozzle top", round(top))
