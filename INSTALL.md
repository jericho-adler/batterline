# Install guide: PancakeBot + Klipper + Batterline

This turns a PancakeBot and a Linux computer into a picture-to-pancake
printer: you design in **Batterline**, press **Print now**, and the bot pours
it. The bot runs [Klipper](https://www.klipper3d.org/) firmware; the computer
runs Klipper's host program, Moonraker (its web API) and Batterline.

You'll end up with:

- the PancakeBot's board running Klipper firmware (the stock firmware backed up first),
- Klipper and Moonraker starting automatically when the computer boots,
- Batterline at **http://localhost:8080**, with Home, Prime, Print, Pause, Cancel,
  E-stop, Power, a progress bar and a Live view of the print,
- a **Batterline** app in the app menu.

Time: about 30 minutes, most of it downloads.

---

## What you need

- A **PancakeBot** (the ATmega2560 board with the DOGM132 LCD and Start / + / − buttons)
  and its USB cable.
- A **Linux computer** that stays connected to the bot while it prints: a laptop,
  or a Raspberry Pi. The guide and scripts assume Ubuntu, Debian, Zorin OS or
  similar, and GNOME for the app launcher. Raspberry Pi OS works for everything
  except the launcher (use the browser instead).
- The **Brave** browser for the app launcher (optional: any browser works at
  http://localhost:8080).

> **Important:** after flashing, the bot does nothing on its own. It needs the
> computer running Klipper plugged in. You can always go back to the stock
> firmware (step 3 makes the backup).

---

## 1. Get the code

```bash
sudo apt-get install -y git
git clone https://github.com/jericho-adler/batterline.git ~/batterline
cd ~/batterline
```

## 2. Run the installer

```bash
~/batterline/host/install.sh
```

It asks for your password where it needs it, and:

1. installs the packages it needs (Python, nginx, avrdude and the AVR compiler);
2. adds you to the `dialout` group so you can use the bot's USB port;
3. downloads Klipper (pinned to the version the firmware below was built from)
   and Moonraker, each in its own Python environment;
4. copies the PancakeBot Klipper config to `~/printer_data/config` (backing up any
   files it would overwrite) and fills in the bot's serial port if it's plugged in;
5. installs and starts the `klipper` and `moonraker` services;
6. installs Mainsail (Klipper's full web interface, with a console) and sets up
   nginx to serve Batterline on port 8080 and Mainsail on port 80;
7. adds the **Batterline** app to your app menu.

**If it says it added you to the `dialout` group, log out and back in once**
before going on.

## 3. Flash Klipper onto the bot

Plug the PancakeBot in by USB and switch it on. Then:

```bash
~/batterline/host/flash-firmware.sh
```

This:

1. finds the bot's USB port (if more than one USB serial device is plugged in,
   unplug the others or pass `--port /dev/serial/by-id/...`);
2. stops Klipper while it works;
3. **backs up the firmware that's on the board now** to
   `~/pancakebot-backup/pancakebot-stock-<date>.hex` (first time only; keep this file);
4. flashes `host/firmware/klipper-atmega2560-e6c3e65.hex` and verifies it;
5. starts Klipper again.

If `printer.cfg` still says `serial: /dev/serial/by-id/REPLACE_ME` (the bot
wasn't plugged in during step 2), fix it now:

```bash
ls /dev/serial/by-id/
nano ~/printer_data/config/printer.cfg     # put that path after "serial:"
sudo systemctl restart klipper
```

## 4. Open Batterline

Open **Batterline** from the app menu, or go to http://localhost:8080 in a
browser. The top bar should show **Bot ready (not homed)** with a green dot.

If it shows **Bot stopped** or **Klipper not ready**, see *Troubleshooting*.

## 5. First checks, before any batter

Homing at startup is **off** in this config until you've done these
(`variable_home_on_startup: False` in `pancakebot_macros.cfg`). Type the
commands below into the console in **Mainsail** (http://localhost, Console page);
where Batterline has a button for it, use that.

1. **Power.** The bot's soft power toggles with each press of **POWER** in
   Batterline. When the bot is on, its air pump hums. If the POWER light shows
   the opposite of the bot, **hold POWER for 2 seconds** to correct the light
   (nothing is sent to the bot).
2. **Endstops.** Run `QUERY_ENDSTOPS` with nothing touching the switches (x and y
   `open`), then while holding each switch (`TRIGGERED`). If one reads backwards,
   remove the `!` from that axis's `endstop_pin` in `printer.cfg`. It's normal for
   X to read `TRIGGERED` if the gantry is parked against the X switch.
3. **Motor directions.** `STEPPER_BUZZ STEPPER=stepper_x` moves X 1 mm forward and
   back ten times; the first move of each pair should be away from the X endstop.
   Same for `stepper_y`. If one runs the wrong way, toggle the `!` on its `dir_pin`.
4. **Homing.** Press **Home** in Batterline, with a hand near the bot's power switch.
5. **Valve.** With an empty bottle, press **Prime** (½ s). You should hear the
   dispenser switch. **If nothing happens, turn the Pressure knob up**: all the
   way down, the pump doesn't run at all.
6. **Console.** The bot's LCD should read `PancakeBot` / `Start: files`. Faint?
   Raise `contrast:` in `pancakebot_console.cfg`. Grey background? Lower it.
7. **Dry run.** In Batterline, load **Teddy sample** and press **Print now** with no
   batter in the bottle. Watch it on the **Live** tab.

When it all checks out, set `variable_home_on_startup: True` in
`~/printer_data/config/pancakebot_macros.cfg` and `sudo systemctl restart klipper`.

## 6. Make pancakes

1. Switch the bot on (**POWER** green), fill the bottle, set the Pressure knob.
2. **Open image** (or the Teddy sample), adjust brightness, shades and size.
3. **Home**, then **Prime** until batter flows evenly.
4. **Print now**. Watch progress in the bar and on the **Live** tab;
   **Pause** closes the valve, **Resume** reopens it, **Cancel** parks the gantry,
   **E-stop** halts everything (then **Restart** and **Home**).

Settings worth knowing (Style and Bot sections):

| Setting | Default | What it does |
|---|---|---|
| Fill pattern | Zigzag | Zigzag or concentric rings inside filled shapes |
| Line spacing | 1.2 × line width | Wider = less batter and time; the batter spreads into the gaps |
| Only fill gaps larger than | 40 mm² | Leftover gaps smaller than this are left to close as the batter spreads |
| Base pancake → Fill | gaps only | Light batter only where the design leaves griddle showing (tick *Pour over the whole design* for a full layer) |
| Wait between shades | 30 s | Lets darker shades cook longer, for contrast. Often a third of the print time; lower it for speed |
| Batter line width | 3.2 mm | Lower if fills come out gappy, raise if they flood |

---

## Updating

After changing Batterline's files, publish them:

```bash
~/batterline/host/update.sh            # copies the web files and reloads nginx
~/batterline/host/update.sh --no-nginx # web files only, no password needed
```

After changing the Klipper config in `host/klipper/`, copy it over and restart:

```bash
cp ~/batterline/host/klipper/*.cfg ~/printer_data/config/
sudo systemctl restart klipper
```

(Copying overwrites any edits you made in `~/printer_data/config`; compare first.)

Updating **Klipper itself** means rebuilding and reflashing the firmware too:
see `host/firmware/README.md`.

## Going back to the stock firmware

```bash
~/batterline/host/flash-firmware.sh --restore ~/pancakebot-backup/pancakebot-stock-<date>.hex
sudo systemctl disable --now klipper
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| **Bot stopped**, *Lost communication with MCU* | USB unplugged or board unpowered. Reconnect, then press **Restart** in Batterline, then **Home**. |
| **Klipper not ready** right after flashing | Wrong `serial:` in `printer.cfg` (step 3), or you're not in `dialout` yet (log out and in). |
| Pump silent | Bot is soft-off (press **POWER**), or the Pressure knob is all the way down. |
| POWER light is the opposite of the bot | The bot's own power button was used. Hold **POWER** 2 s to correct the light. |
| http://localhost/batterline shows Mainsail | Mainsail's service worker takes over every page on port 80. Use **http://localhost:8080**. |
| Taskbar shows a gear instead of the icon | Start Batterline from the app menu (the launcher sets the window class). |
| Home or Prime greyed out | The bot is off (POWER grey), not ready, or printing. |
| Logs | `~/printer_data/logs/klippy.log`, `~/printer_data/logs/moonraker.log` |

## What's where

| Path | |
|---|---|
| `~/batterline` | this repo: Batterline + `host/` setup |
| `/var/www/batterline` | the published copy nginx serves on :8080 |
| `~/printer_data/config` | live Klipper config (`printer.cfg`, `pancakebot_*.cfg`, `moonraker.conf`) |
| `~/printer_data/gcodes` | G-code files; Batterline uploads to `gcodes/batterline/` |
| `~/klipper`, `~/moonraker` | Klipper and Moonraker source, with `~/klippy-env`, `~/moonraker-env` |
| `/etc/systemd/system/klipper.service`, `moonraker.service` | the services |
| `/etc/nginx/sites-available/batterline` | web server config |
| `~/pancakebot-backup` | stock firmware backup |
