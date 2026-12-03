# PancakeBot front console for Klipper: DOGM132 LCD plus the Start, + and -
# buttons, behaving like the stock PancakeBot firmware's console.
#
#   Start   idle      -> open the file list (+/- scroll, Start prints)
#           printing  -> PAUSE
#           paused    -> RESUME, or hold for cancel_hold_time -> CANCEL_PRINT
#   + / -   first press shows the speed override, further presses within
#           speed_display_time change it by speed_step percent
#
# The LCD is an Electronic Assembly DOGM132 (ST7565R controller, 132x32
# pixels) mounted upside down. Text uses Klipper's 8x16 font: 16 columns by
# 2 rows.
#
# Copy or symlink this file into ~/klipper/klippy/extras/ and add a
# [pancakebot_console] section (see pancakebot_console.cfg).
#
# This file may be distributed under the terms of the GNU GPLv3 license.
import logging, os, textwrap
from .display import uc1701

LCD_UPDATE_TIME = .500
BUTTON_REPEAT_GUARD = .150   # ignore switch bounce shorter than this
MIN_PRESS_TIME = .020        # stock firmware ignores presses under 20 ms

BITREV = bytearray([int('{:08b}'.format(i)[::-1], 2) for i in range(256)])


######################################################################
# DOGM132 (ST7565R 132x32) display driver
######################################################################

class DOGM132(uc1701.DisplayBase):
    WIDTH = 132
    PAGES = 4   # 32 rows / 8 rows per controller page
    def __init__(self, config):
        io = uc1701.SPI4wire(config, 'a0_pin')
        # 16 text columns are 128 px wide; centre them on the 132 px panel
        uc1701.DisplayBase.__init__(self, io, columns=self.WIDTH, x_offset=2)
        self.contrast = config.getint('contrast', 10, minval=0, maxval=63)
        self.rotate = config.getboolean('rotate_180', True)
        self.sent = [None] * self.PAGES
    def init(self):
        # Register setup from u8glib's DOGM132 driver (used by the stock
        # firmware), preceded by a software reset so a Klipper restart
        # starts from a known state.
        self.send([0xE2,                # software reset
                   0x40,                # display start line 0
                   0xA0,                # segment direction normal
                   0xC8,                # COM direction reversed
                   0xA6,                # not inverted
                   0xA2,                # LCD bias 1/9
                   0x2F,                # booster, regulator, follower on
                   0xF8, 0x00,          # booster ratio 4x
                   0x23,                # V0 resistor ratio
                   0x81, self.contrast, # electronic volume (contrast)
                   0xAC, 0x00,          # static indicator off
                   0xAF])               # display on
        self.sent = [None] * self.PAGES
        self.flush()
    def get_page(self, page):
        # Return what the controller should hold for one 8-pixel page,
        # applying the 180 degree rotation done by u8g's setRot180()
        if not self.rotate:
            return bytearray(self.vram[page][:self.WIDTH])
        src = self.vram[self.PAGES - 1 - page]
        return bytearray([BITREV[b] for b in reversed(src[:self.WIDTH])])
    def flush(self):
        for page in range(self.PAGES):
            new_data = self.get_page(page)
            old_data = self.sent[page]
            if old_data is None:
                # First write: send the whole page
                diffs = [[i, min(16, self.WIDTH - i)]
                         for i in range(0, self.WIDTH, 16)]
            elif new_data == old_data:
                continue
            else:
                diffs = [[i, 1] for i, (n, o)
                         in enumerate(zip(new_data, old_data)) if n != o]
                # Batch nearby changes, as in Klipper's uc1701 driver
                for i in range(len(diffs) - 2, -1, -1):
                    pos, count = diffs[i]
                    nextpos, nextcount = diffs[i + 1]
                    if pos + 5 >= nextpos and nextcount < 16:
                        diffs[i][1] = nextcount + (nextpos - pos)
                        del diffs[i + 1]
            for col, count in diffs:
                self.send([0xB0 | page, 0x10 | (col >> 4), col & 0x0F])
                self.send(new_data[col:col + count], is_data=True)
            self.sent[page] = new_data
    def get_dimensions(self):
        return (16, 2)
    def draw_progress_bar(self, row, value):
        # Full-width bar on one text row (same drawing as Klipper's display)
        width = 16
        value = max(0., min(1., value))
        pixels = -1 << int(width * 8 * (1. - value) + .5)
        pixels |= (1 << (width * 8 - 1)) | 1
        for i in range(width):
            data = [0xff] + [(pixels >> (i * 8)) & 0xff] * 14 + [0xff]
            self.write_graphics(width - 1 - i, row, data)


######################################################################
# Console logic
######################################################################

def _fit(text, width=16):
    text = text[:width]
    return text + ' ' * (width - len(text))

def _short_name(path):
    name = os.path.basename(path or '')
    for ext in ('.gcode', '.gco', '.g'):
        if name.lower().endswith(ext):
            return name[:-len(ext)]
    return name

class PancakeBotConsole:
    def __init__(self, config):
        self.printer = config.get_printer()
        self.reactor = self.printer.get_reactor()
        self.gcode = self.printer.lookup_object('gcode')
        self.lcd = None
        if config.get('cs_pin', None) is not None:
            self.lcd = DOGM132(config)
        else:
            # Accept the LCD tuning options even when the LCD is unused
            config.getint('contrast', 10)
            config.getboolean('rotate_180', True)
        self.speed_step = config.getint('speed_step', 5, minval=1, maxval=100)
        self.min_speed = config.getint('min_speed', 10, minval=1)
        self.max_speed = config.getint('max_speed', 999,
                                       minval=self.min_speed)
        self.cancel_hold_time = config.getfloat('cancel_hold_time', 3.,
                                                minval=.5)
        self.speed_display_time = config.getfloat('speed_display_time', 5.,
                                                  above=0.)
        self.menu_timeout = config.getfloat('menu_timeout', 15., above=0.)
        # Buttons
        buttons = self.printer.load_object(config, 'buttons')
        buttons.register_buttons([config.get('start_pin')], self._start_event)
        buttons.register_button_push(config.get('up_pin'),
                                     (lambda t: self._plus_minus(t, 1)))
        buttons.register_button_push(config.get('down_pin'),
                                     (lambda t: self._plus_minus(t, -1)))
        self.printer.load_object(config, 'display_status')
        # Console state
        self.start_down_time = None
        self.last_push = {}
        self.speed_shown_until = 0.
        self.menu_files = None
        self.menu_pos = 0
        self.menu_until = 0.
        self.notice = None
        self.notice_until = 0.
        self.screen_timer = None
        self.printer.register_event_handler('klippy:ready',
                                            self._handle_ready)
    def _handle_ready(self):
        if self.lcd is None:
            return
        self.lcd.init()
        self.screen_timer = self.reactor.register_timer(
            self._screen_update, self.reactor.NOW)
    def get_status(self, eventtime):
        return {'menu_open': self.menu_files is not None}
    # Helpers
    def _is_ready(self):
        return self.printer.get_state_message()[1] == 'ready'
    def _status(self, name, eventtime):
        obj = self.printer.lookup_object(name, None)
        if obj is None:
            return {}
        return obj.get_status(eventtime)
    def _print_state(self, eventtime):
        return self._status('print_stats', eventtime).get('state', 'standby')
    def _run(self, script):
        try:
            self.gcode.run_script(script)
        except self.gcode.error as e:
            self._show_notice(str(e), self.reactor.monotonic())
        except Exception:
            logging.exception("pancakebot_console: error running '%s'",
                              script)
            self._show_notice("Command failed", self.reactor.monotonic())
    def _show_notice(self, text, eventtime, duration=4.):
        lines = textwrap.wrap(text, 16)[:2] + ["", ""]
        self.notice = (lines[0], lines[1])
        self.notice_until = eventtime + duration
        self._redraw()
    def _redraw(self):
        if self.screen_timer is not None:
            self.reactor.update_timer(self.screen_timer, self.reactor.NOW)
    def _debounced(self, key, eventtime):
        last = self.last_push.get(key, -99.)
        self.last_push[key] = eventtime
        return eventtime - last < BUTTON_REPEAT_GUARD
    # Start button
    def _start_event(self, eventtime, state):
        if state:
            self.start_down_time = eventtime
            return
        down_time, self.start_down_time = self.start_down_time, None
        if down_time is None or not self._is_ready():
            return
        held = eventtime - down_time
        if held < MIN_PRESS_TIME or self._debounced('start', eventtime):
            return
        print_state = self._print_state(eventtime)
        if print_state in ('printing', 'paused'):
            self.menu_files = None
        if print_state == 'paused':
            if held >= self.cancel_hold_time:
                self._run("CANCEL_PRINT")
            else:
                self._run("RESUME")
        elif print_state == 'printing':
            self._run("PAUSE")
        elif self.menu_files is not None:
            self._menu_select(eventtime)
        else:
            self._menu_open(eventtime)
        self._redraw()
    # + and - buttons
    def _plus_minus(self, eventtime, direction):
        if not self._is_ready() or self._debounced(direction, eventtime):
            return
        if self._print_state(eventtime) in ('printing', 'paused'):
            self.menu_files = None
        if self.menu_files is not None:
            count = len(self.menu_files)
            self.menu_pos = (self.menu_pos - direction) % count
            self.menu_until = eventtime + self.menu_timeout
            self._redraw()
            return
        if eventtime < self.speed_shown_until:
            factor = self._status('gcode_move', eventtime).get(
                'speed_factor', 1.)
            speed = int(round(factor * 100.)) + direction * self.speed_step
            speed = max(self.min_speed, min(self.max_speed, speed))
            self._run("M220 S%d" % (speed,))
        self.speed_shown_until = eventtime + self.speed_display_time
        self._redraw()
    # File list
    def _menu_open(self, eventtime):
        if self.lcd is None:
            self.gcode.respond_info(
                "Start button: choose a file in the web interface")
            return
        sdcard = self.printer.lookup_object('virtual_sdcard', None)
        if sdcard is None:
            self._show_notice("No virtual_sdcard section", eventtime)
            return
        try:
            files = [f for f, size in sdcard.get_file_list(check_subdirs=True)]
        except Exception:
            logging.exception("pancakebot_console: file list")
            self._show_notice("Can't read the file list", eventtime)
            return
        if not files:
            self._show_notice("No G-code files. Upload one first", eventtime)
            return
        # Newest first, so a file that was just uploaded is at the top
        base = getattr(sdcard, 'sdcard_dirname', '')
        def mtime(name):
            try:
                return os.path.getmtime(os.path.join(base, name))
            except OSError:
                return 0.
        files.sort(key=mtime, reverse=True)
        self.menu_files = files
        self.menu_pos = 0
        self.menu_until = eventtime + self.menu_timeout
    def _menu_select(self, eventtime):
        fname = self.menu_files[self.menu_pos]
        self.menu_files = None
        self._redraw()
        self._run('SDCARD_PRINT_FILE FILENAME="%s"' % (fname,))
    # Screen
    def _compose(self, eventtime):
        # Returns (row0, row1, progress or None)
        if self.menu_files is not None and eventtime > self.menu_until:
            self.menu_files = None
        state = self._print_state(eventtime)
        if (self.start_down_time is not None and state == 'paused'
            and eventtime - self.start_down_time >= self.cancel_hold_time):
            return "Release to", "cancel the print", None
        if self.notice is not None:
            if eventtime < self.notice_until:
                return self.notice[0], self.notice[1], None
            self.notice = None
        if self.menu_files is not None:
            files, pos = self.menu_files, self.menu_pos
            top = max(0, min(pos, len(files) - 2))
            rows = []
            for i in range(top, top + 2):
                if i < len(files):
                    mark = '>' if i == pos else ' '
                    rows.append(mark + _short_name(files[i]))
                else:
                    rows.append("")
            return rows[0], rows[1], None
        dstatus = self._status('display_status', eventtime)
        message = dstatus.get('message') or ''
        progress = dstatus.get('progress', 0.)
        pstats = self._status('print_stats', eventtime)
        line2 = None
        if eventtime < self.speed_shown_until:
            factor = self._status('gcode_move', eventtime).get(
                'speed_factor', 1.)
            line2 = "Speed: %d%%" % (int(round(factor * 100.)),)
        elif message:
            line2 = message
        pct = "%3d%%" % (int(progress * 100.),)
        if state == 'printing':
            if line2 is None:
                return "Printing    " + pct, "", progress
            return "Printing    " + pct, line2, None
        if state == 'paused':
            if line2 is None:
                if int(eventtime / 2.) % 2:
                    line2 = "Hold %ds=cancel" % (
                        int(round(self.cancel_hold_time)),)
                else:
                    line2 = "Start=resume"
            return "Paused      " + pct, line2, None
        if state == 'complete':
            title = "Done!"
        elif state == 'cancelled':
            title = "Cancelled"
        elif state == 'error':
            title = "Print error"
            line2 = line2 or pstats.get('message', '')
        else:
            title = "PancakeBot"
            line2 = line2 or "Start: files"
        if line2 is None:
            line2 = _short_name(pstats.get('filename'))
        return title, line2, None
    def _screen_update(self, eventtime):
        if self.printer.is_shutdown():
            return self.reactor.NEVER
        try:
            row0, row1, bar = self._compose(eventtime)
            self.lcd.clear()
            self.lcd.write_text(0, 0, _fit(row0).encode('ascii', 'replace'))
            self.lcd.write_text(0, 1, _fit(row1).encode('ascii', 'replace'))
            if bar is not None:
                self.lcd.draw_progress_bar(1, bar)
            self.lcd.flush()
        except Exception:
            logging.exception("pancakebot_console: screen update")
        return eventtime + LCD_UPDATE_TIME

def load_config(config):
    return PancakeBotConsole(config)
