# PancakeBot Klipper config

Klipper configuration for the PancakeBot (ATmega2560 board, Marlin 1.0.2 fork
stock firmware), copied by `host/install.sh` to `~/printer_data/config`.

| File | |
|---|---|
| `printer.cfg` | pins, motion, valve outputs, LEDs, power key (`serial:` is filled in by install.sh) |
| `pancakebot_macros.cfg` | valve (`M106`/`M107`), pause/resume, PancakePainter compatibility, power |
| `pancakebot_console.cfg` | LCD and Start / + / − buttons (needs `klippy_extras/pancakebot_console.py`) |
| `pancakebot_buttons.cfg` | buttons only, if you'd rather not add the Python module |
| `moonraker.conf` | Moonraker, local-only, trusts this computer |
| `dry_run_smiley.gcode` | PancakePainter-format test print |

## Changes from the original port

- **Power.** The soft-power line (D11) turned out to toggle the bot on and off
  with each 1 s pulse, not just switch it off. `POWER_TOGGLE` pulses it and
  remembers the state in `pancakebot_variables.cfg` (`[save_variables]`), since
  the board can't sense it. `POWER_ON` / `POWER_OFF` only pulse when needed;
  `SET_POWER_STATE ON=0|1` corrects the remembered state without pulsing.
- **Startup homing is off** (`variable_home_on_startup: False`) until the first
  checks in INSTALL.md are done.

Confirmed on a real bot: pins, valve and pump, homing, Prime, the power toggle,
emergency stop and restart. See INSTALL.md for the rest of the first checks.

Licensed GPLv3 (`LICENSE`), like Klipper and the PancakeBot stock firmware.
