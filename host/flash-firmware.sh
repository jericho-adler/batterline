#!/bin/bash
# Flashes Klipper onto the PancakeBot's ATmega2560 board over USB.
#
#   host/flash-firmware.sh                 back up the stock firmware (first time
#                                          only), then flash the prebuilt Klipper
#   host/flash-firmware.sh --restore FILE  put a backed-up firmware back on
#   host/flash-firmware.sh --port /dev/serial/by-id/...   pick the port yourself
#
# The board's bootloader is the standard Arduino Mega one (avrdude "wiring"
# protocol, 115200 baud), the same one the stock firmware was uploaded with.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
HEX="$HERE/firmware/klipper-atmega2560-e6c3e65.hex"
BACKUP_DIR="$HOME/pancakebot-backup"
PORT=""; RESTORE=""

while [ $# -gt 0 ]; do
    case "$1" in
        --port) PORT="$2"; shift 2 ;;
        --restore) RESTORE="$2"; shift 2 ;;
        -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
        *) echo "Unknown option $1" >&2; exit 1 ;;
    esac
done

command -v avrdude >/dev/null || { echo "avrdude isn't installed: sudo apt-get install avrdude" >&2; exit 1; }

if [ -z "$PORT" ]; then
    PORTS=(/dev/serial/by-id/*)
    if [ ${#PORTS[@]} -ne 1 ] || [ ! -e "${PORTS[0]}" ]; then
        echo "Found ${#PORTS[@]} USB serial devices; plug in only the PancakeBot, or use --port." >&2
        ls -l /dev/serial/by-id/ 2>/dev/null || true
        exit 1
    fi
    PORT="${PORTS[0]}"
fi
echo "PancakeBot port: $PORT"

AVR=(avrdude -p atmega2560 -c wiring -b 115200 -P "$PORT")

# Klipper holds the port open while it runs
KLIPPER_WAS_RUNNING=0
if systemctl is-active -q klipper 2>/dev/null; then
    KLIPPER_WAS_RUNNING=1
    echo "Stopping Klipper while flashing..."
    sudo systemctl stop klipper
fi
restart_klipper() { [ $KLIPPER_WAS_RUNNING -eq 1 ] && sudo systemctl start klipper && echo "Klipper started again."; }
trap restart_klipper EXIT

if [ -n "$RESTORE" ]; then
    echo "Restoring $RESTORE ..."
    "${AVR[@]}" -D -U "flash:w:$RESTORE:i"
    echo "Restored. (Stop Klipper for good if you've gone back to the stock firmware: sudo systemctl disable --now klipper)"
    exit 0
fi

(cd "$HERE/firmware" && sha256sum -c --quiet SHA256SUMS) || { echo "Firmware file checksum doesn't match" >&2; exit 1; }

mkdir -p "$BACKUP_DIR"
if ! ls "$BACKUP_DIR"/pancakebot-stock*.hex >/dev/null 2>&1; then
    BK="$BACKUP_DIR/pancakebot-stock-$(date +%Y%m%d-%H%M%S).hex"
    echo "Backing up the firmware currently on the board to $BK (takes ~30 s)..."
    "${AVR[@]}" -U "flash:r:$BK:i"
    echo "Backup saved. Keep it: it's how you go back to the stock firmware."
else
    echo "A stock firmware backup already exists in $BACKUP_DIR; not making another."
fi

echo "Flashing Klipper ($(basename "$HEX"))..."
"${AVR[@]}" -D -U "flash:w:$HEX:i"
echo "Flashed and verified."
