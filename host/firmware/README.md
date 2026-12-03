# Klipper firmware for the PancakeBot board

`klipper-atmega2560-e6c3e65.hex` is Klipper's micro-controller firmware built
for the PancakeBot's controller (ATmega2560, 16 MHz, serial on UART0 at
250000 baud). Flash it with `host/flash-firmware.sh`.

| | |
|---|---|
| Klipper source | https://github.com/Klipper3d/klipper, commit `e6c3e65fd583f2759f60dbec20a559e45d08fbd3` (27 Nov 2026) |
| Build config | `klipper.config` (copy to `~/klipper/.config`) |
| Size | 45 KB of the board's 256 KB flash |
| SHA-256 | see `SHA256SUMS` |

## Keep the firmware and the host on the same Klipper version

Klipper's host program and the board firmware must come from compatible
versions. `host/install.sh` checks Klipper out at the commit above to match
this file. If you update Klipper on the computer (`git pull` in `~/klipper`),
rebuild and reflash the firmware too:

```bash
cd ~/klipper
cp ~/batterline/host/firmware/klipper.config .config
make olddefconfig && make clean && make
sudo systemctl stop klipper
make flash FLASH_DEVICE=/dev/serial/by-id/<your-device>
sudo systemctl start klipper
```

## Licence

Klipper is free software under the GNU GPLv3. This binary is built unmodified
from the source commit above with `klipper.config`; the full source is at the
link above. See `../klipper/LICENSE` for the licence text.
