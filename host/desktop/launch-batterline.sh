#!/bin/bash
# Opens Batterline (design + bot controls) as its own app window.
# Klipper, Moonraker and nginx start at boot; this only opens the window,
# after checking they're up.
URL="http://localhost:8080"
PROFILE="$HOME/.local/share/pancakebot/browser-profile"

say() { # title, message, kind (info|warning|error)
    if command -v zenity >/dev/null; then
        zenity "--$3" --title="$1" --text="$2" --width=380 2>/dev/null
    else
        notify-send "$1" "$2"
    fi
}

# Just after boot the web server may still be starting: give it up to 20 s
for _ in $(seq 20); do
    curl -fs -o /dev/null --max-time 2 "$URL" && break
    sleep 1
done
if ! curl -fs -o /dev/null --max-time 2 "$URL"; then
    say "Batterline" "Batterline isn't answering at $URL.\n\nThe web server (nginx) may not be running. In a terminal, try:\n  sudo systemctl restart nginx" error
    exit 1
fi

# The page works without these, but can't drive the bot; say so up front
if ! systemctl is-active -q klipper || ! systemctl is-active -q moonraker; then
    notify-send -i batterline "Batterline" \
        "Klipper or Moonraker isn't running, so the bot controls will be missing. Try: sudo systemctl restart klipper moonraker"
fi

mkdir -p "$PROFILE"
# X11 (XWayland): on native Wayland Brave ignores --class, so GNOME can't tie
# the window to pancakebot.desktop and the dock shows a generic icon.
exec brave-browser \
    --user-data-dir="$PROFILE" \
    --ozone-platform=x11 \
    --class=Batterline \
    --app="$URL" \
    --no-first-run \
    --no-default-browser-check \
    --window-size=1440,960 \
    "$@"
