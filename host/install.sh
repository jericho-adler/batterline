#!/bin/bash
# Sets up a Linux computer (Ubuntu/Debian/Zorin, GNOME) as the PancakeBot's
# host: Klipper + Moonraker as services, nginx serving Batterline on
# http://localhost:8080 (and Mainsail on http://localhost if you add it), the
# PancakeBot Klipper config, and a "Batterline" app launcher.
#
# Run it as your normal user from the repo folder; it asks for sudo where it
# needs it. Flashing Klipper onto the bot's board is a separate step: see
# host/README.md.
set -e

REPO="$(cd "$(dirname "$0")/.." && pwd)"
H="$REPO/host"
CONFIG="$HOME/printer_data/config"
say() { echo -e "\n### $*"; }

if [ "$EUID" -eq 0 ]; then echo "Run this as your normal user, not root." >&2; exit 1; fi

say "System packages"
sudo apt-get update
sudo apt-get install -y git python3-venv python3-dev libffi-dev build-essential \
    libsodium-dev zlib1g-dev libjpeg-dev curl unzip nginx \
    avrdude gcc-avr binutils-avr avr-libc
# Serial access to the bot's USB port
if ! id -nG | grep -qw dialout; then
    sudo usermod -aG dialout "$USER"
    echo "Added $USER to the dialout group: log out and back in once after this script."
fi

say "Klipper"
# Pinned to the commit host/firmware/*.hex was built from: the host and the
# board firmware must be compatible versions (see host/firmware/README.md).
KLIPPER_COMMIT=e6c3e65fd583f2759f60dbec20a559e45d08fbd3
if [ ! -d "$HOME/klipper" ]; then
    git clone https://github.com/Klipper3d/klipper.git "$HOME/klipper"
    git -C "$HOME/klipper" checkout -q "$KLIPPER_COMMIT"
elif [ "$(git -C "$HOME/klipper" rev-parse HEAD)" != "$KLIPPER_COMMIT" ]; then
    echo "Note: ~/klipper is not at $KLIPPER_COMMIT. Leaving it as is; rebuild the firmware to match (host/firmware/README.md)."
fi
[ -d "$HOME/klippy-env" ] || python3 -m venv "$HOME/klippy-env"
"$HOME/klippy-env/bin/pip" install -q -r "$HOME/klipper/scripts/klippy-requirements.txt"
ln -sf "$H/klipper/klippy_extras/pancakebot_console.py" "$HOME/klipper/klippy/extras/pancakebot_console.py"
EXCLUDE="$HOME/klipper/.git/info/exclude"
grep -qx "klippy/extras/pancakebot_console.py" "$EXCLUDE" 2>/dev/null || echo "klippy/extras/pancakebot_console.py" >> "$EXCLUDE"

say "Moonraker"
[ -d "$HOME/moonraker" ] || git clone https://github.com/Arksine/moonraker.git "$HOME/moonraker"
[ -d "$HOME/moonraker-env" ] || python3 -m venv "$HOME/moonraker-env"
"$HOME/moonraker-env/bin/pip" install -q -r "$HOME/moonraker/scripts/moonraker-requirements.txt"

say "Printer config"
mkdir -p "$HOME/printer_data/"{config,logs,gcodes,systemd,comms,database}
STAMP="$(date +%Y%m%d-%H%M%S)"
for f in printer.cfg pancakebot_macros.cfg pancakebot_console.cfg pancakebot_buttons.cfg moonraker.conf; do
    if [ -e "$CONFIG/$f" ] && ! cmp -s "$CONFIG/$f" "$H/klipper/$f"; then
        cp "$CONFIG/$f" "$CONFIG/$f.bak-$STAMP"
        echo "Backed up your existing $f to $f.bak-$STAMP"
    fi
    cp "$H/klipper/$f" "$CONFIG/$f"
done
[ -e "$CONFIG/pancakebot_variables.cfg" ] || printf '[Variables]\nbot_power = 1\n\n' > "$CONFIG/pancakebot_variables.cfg"
cp -n "$H/klipper/dry_run_smiley.gcode" "$HOME/printer_data/gcodes/" 2>/dev/null || true
SERIALS=(/dev/serial/by-id/*)
if [ ${#SERIALS[@]} -eq 1 ] && [ -e "${SERIALS[0]}" ]; then
    sed -i "s#^serial: /dev/serial/by-id/REPLACE_ME#serial: ${SERIALS[0]}#" "$CONFIG/printer.cfg"
    echo "Set [mcu] serial to ${SERIALS[0]}"
else
    echo "Plug in the bot, then set [mcu] serial in $CONFIG/printer.cfg (ls /dev/serial/by-id/)"
fi

say "Services"
for s in klipper moonraker; do
    sed -e "s#@HOME@#$HOME#g" -e "s#@USER@#$USER#g" "$H/systemd/$s.service.in" | sudo tee "/etc/systemd/system/$s.service" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable --now klipper moonraker

say "Mainsail (full Klipper console, http://localhost)"
if [ ! -f /var/www/mainsail/index.html ]; then
    TMP="$(mktemp -d)"
    curl -fsSL -o "$TMP/mainsail.zip" https://github.com/mainsail-crew/mainsail/releases/latest/download/mainsail.zip
    sudo mkdir -p /var/www/mainsail
    sudo unzip -q -o "$TMP/mainsail.zip" -d /var/www/mainsail
    rm -rf "$TMP"
fi

say "Web server (Batterline on :8080)"
sudo cp "$H/nginx/batterline.conf" /etc/nginx/sites-available/batterline
sudo ln -sf /etc/nginx/sites-available/batterline /etc/nginx/sites-enabled/batterline
sudo rm -f /etc/nginx/sites-enabled/default
sudo mkdir -p /var/www/batterline
sudo chown -R "$USER": /var/www/batterline
"$H/update.sh" --no-nginx
sudo nginx -t
sudo systemctl reload nginx || sudo systemctl restart nginx

say "App launcher"
ICONS="$HOME/.local/share/icons/hicolor"
mkdir -p "$ICONS/scalable/apps" "$HOME/.local/share/applications"
cp "$REPO/img/icon.svg" "$ICONS/scalable/apps/batterline.svg"
chmod +x "$H/desktop/launch-batterline.sh"
sed -e "s#@REPO@#$REPO#g" "$H/desktop/batterline.desktop.in" > "$HOME/.local/share/applications/batterline.desktop"
gtk-update-icon-cache -f -t "$ICONS" >/dev/null 2>&1 || true
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
command -v brave-browser >/dev/null || echo "Note: the launcher opens Batterline in Brave (brave-browser). Install Brave, or edit host/desktop/launch-batterline.sh to use another Chromium browser."

say "Done"
echo "Open 'Batterline' from your app menu, or http://localhost:8080"
echo "Mainsail (Klipper console) is at http://localhost"
echo "Before the first pour, run the first checks in host/README.md."
