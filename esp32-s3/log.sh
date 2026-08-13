#!/usr/bin/env bash
#
# Stream and pretty-print the ESP32-S3's live log from the serial port.
#
# The firmware logs Bunyan JSON, one object per line (see lib/Logger/Logger.cpp),
# which is dense to read raw. By default this decodes each record into a
# readable, colourised line and passes any non-JSON output (the ESP-IDF boot
# banner, panic dumps) straight through.
#
# Usage:
#   ./log.sh                        # follow the live log, pretty-printed
#   ./log.sh --raw                  # PlatformIO's interactive monitor instead
#   ./log.sh -l warn                # only WARN and above (trace|debug|info|warn|error|fatal)
#   ./log.sh -p /dev/ttyUSB0        # override the auto-detected port
#   ./log.sh -b 74880               # override the baud rate
#   ./log.sh -h | --help
#
# Notes:
#   The board logs at 115200 (Serial.begin in src/main.cpp) while platformio.ini
#   pins no monitor_speed, so this script passes the baud explicitly — a bare
#   `pio device monitor` would use PlatformIO's 9600 default and print garbage.
#
#   The pretty path reads the port directly (pyserial, else stty+cat) because
#   `pio device monitor` wraps miniterm, which needs an interactive terminal and
#   crashes as soon as its output is piped. --raw hands over to that monitor for
#   its interactive hotkeys (Ctrl-T menu, filters) with no post-processing.
#
#   This shows the CURRENT (live) log only. The firmware also persists to
#   /system.log on the SD card (LOG_ENABLE_FILE=1); there is no HTTP endpoint
#   for it, so reading that history means pulling the card. Logs also stream
#   over BLE to the app's Settings > Logs section.
#
#   Silence usually means the board is in deep sleep rather than a broken port:
#   press the button to wake it, or re-flash with ./build.sh --deploy.
#
# Exit codes: 0 on clean exit (Ctrl-C), 1 if no board is detected.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

info()    { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error()   { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

usage() {
    sed -n '3,36p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

PORT=""
BAUD="115200"
RAW=0
MIN_LEVEL=0

# Bunyan numeric levels (lib/Logger/Logger.h).
_level_value() {
    case "${1,,}" in
        trace) echo 10 ;;
        debug) echo 20 ;;
        info)  echo 30 ;;
        warn|warning) echo 40 ;;
        error) echo 50 ;;
        fatal) echo 60 ;;
        [0-9]*) echo "$1" ;;
        *) return 1 ;;
    esac
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        -h|--help) usage 0 ;;
        --raw)     RAW=1; shift ;;
        -p|--port) PORT="$2"; shift 2 ;;
        -b|--baud) BAUD="$2"; shift 2 ;;
        -l|--level)
            if ! MIN_LEVEL="$(_level_value "$2")"; then
                error "Unknown log level: '$2' (expected trace|debug|info|warn|error|fatal or a number)"
                exit 1
            fi
            shift 2
            ;;
        *) error "Unknown option: $1"; usage 1 ;;
    esac
done

# Detect a connected ESP32-S3 serial port. Echoes the port path, empty if none.
_detect_esp32_port() {
    pio device list 2>/dev/null | grep -Eo "^/dev/(ttyACM|ttyUSB)[0-9]+" | head -n1
}

if [[ -z "$PORT" ]]; then
    PORT="$(_detect_esp32_port)"
fi

if [[ -z "$PORT" || ! -e "$PORT" ]]; then
    error "No ESP32-S3 detected on /dev/ttyACM* or /dev/ttyUSB*."
    error "Connect the board, or pass an explicit port: $0 -p /dev/ttyUSB0"
    exit 1
fi

if [[ "$RAW" -eq 1 ]]; then
    info "Following $PORT at ${BAUD} baud (PlatformIO monitor). Ctrl-C to stop."
    exec pio device monitor -d "$SCRIPT_DIR" -p "$PORT" -b "$BAUD"
fi

if ! command -v jq >/dev/null 2>&1; then
    error "jq is required for pretty-printing (install it, or use: $0 --raw)"
    exit 1
fi

# Pick a python that has pyserial. PlatformIO ships one in its own venv, so this
# resolves even when the system python lacks the module.
_python_with_pyserial() {
    local pio_bin cand
    pio_bin="$(command -v pio 2>/dev/null || true)"
    for cand in "${pio_bin:+$(dirname "$pio_bin")/python}" python3; do
        [[ -n "$cand" ]] || continue
        if "$cand" -c "import serial" >/dev/null 2>&1; then
            echo "$cand"
            return 0
        fi
    done
    return 1
}

# Emit one line per '\n' from the port, unbuffered. pyserial when available
# (it asserts DTR, which some USB-CDC boards need before they will transmit);
# stty+cat as a dependency-free fallback.
_read_serial() {
    local py
    if py="$(_python_with_pyserial)"; then
        "$py" - "$PORT" "$BAUD" <<'PY'
import sys
import time

import serial

port, baud = sys.argv[1], int(sys.argv[2])
try:
    with serial.Serial(port, baud, timeout=0.2) as s:
        try:
            # BOTH control lines must be driven LOW, and pyserial asserts BOTH on
            # open, so neither can be left at its default.
            #
            # RTS drives EN. Leaving it asserted holds the chip in RESET for as
            # long as this reader is attached: the port is then completely silent
            # and the board never advertises. Measured: opening without touching
            # RTS gave 0 lines in 8 s; toggling it True->False gave a full boot log
            # (154 lines). Setting it False here doubles as the wake-up pulse,
            # which is why attaching the logger now boots a deep-sleeping board.
            #
            # DTR drives GPIO0, and GPIO0 is cfg::BUTTON (Config.h: BUTTON = 0).
            # Asserting DTR reads as "shutter button held down", so setup() spins
            # forever in waitForButtonRelease(): the log shows the boot lines up to
            # "[BOOT] cold boot" and NOTHING after, loop() never runs, the boot
            # scan never starts, and every Wi-Fi op is refused as busy — while BLE
            # keeps answering, because the NimBLE host task came up earlier. That
            # looks exactly like wedged firmware and is purely this line.
            s.dtr = False
            s.rts = True
            time.sleep(0.15)
            s.rts = False
        except (OSError, serial.SerialException):
            # Not a real UART (pty, some adapters) — it just means we cannot
            # drive DTR, not that the port is unreadable.
            pass
        buf = b""
        while True:
            buf += s.read(4096)
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                print(line.decode("utf-8", "replace").rstrip("\r"), flush=True)
except KeyboardInterrupt:
    pass
except serial.SerialException as exc:
    sys.exit("serial error: %s" % exc)
PY
    else
        stty -F "$PORT" "$BAUD" cs8 -cstopb -parenb raw -echo -hupcl
        cat "$PORT"
    fi
}

info "Following $PORT at ${BAUD} baud. Ctrl-C to stop."

# Decode Bunyan records into "[uptime] LEVEL TAG message"; anything that is not
# a log record (boot banner, panic dump) passes through untouched.
# --unbuffered so lines still appear live when stdout is a file or another pipe
# (jq only auto-flushes when writing to a terminal).
_read_serial \
  | jq -Rr --unbuffered --argjson min "$MIN_LEVEL" '
      (fromjson? // null) as $l
      | if ($l | type) != "object" or ($l.level | type) != "number" then
            .
        elif $l.level < $min then
            empty
        else
            ( { "10": "[2mTRACE[0m",
                "20": "[2mDEBUG[0m",
                "30": "[32mINFO [0m",
                "40": "[33mWARN [0m",
                "50": "[31mERROR[0m",
                "60": "[1;31mFATAL[0m" }[$l.level | tostring]
              // "L\($l.level)" ) as $lvl
            | (($l.time // 0) / 1000 | floor) as $sec
            | ("00\(($l.time // 0) % 1000)" | .[-3:]) as $ms
            | "[2m[\($sec).\($ms)s][0m \($lvl) [36m\($l.tag // "-")[0m \($l.msg)"
        end
    '
