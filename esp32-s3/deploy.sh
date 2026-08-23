#!/usr/bin/env bash
#
# Flash the firmware to a connected ESP32-S3 board.
#
# Usage:
#   ./deploy.sh [-p PORT] [-c CAMERA] [--enable-usb-msc]
#   ./deploy.sh [PORT] [CAMERA]
#
# Options:
#   -p, --port          Serial upload port      (default: /dev/ttyACM0)
#   -c, --camera        Camera sensor to build  (default: OV3660)
#   --enable-usb-msc    Build with USB Mass Storage SD-card sharing.
#   -h, --help          Show this help and exit
#
# Supported cameras map to PlatformIO envs (see platformio.ini):
#   OV3660 -> realhw_ov3660
#   OV2640 -> realhw
#   OV5640 -> realhw_ov5640   (UNVERIFIED on hardware — see platformio.ini)
#
# --enable-usb-msc sets USB_MSC=1, which makes scripts/usb_msc_flag.py strip the
# board's -DARDUINO_USB_MODE=1 (USB-Serial-JTAG) and build in USB-OTG mode with
# -DARDUINO_USB_MODE=0 -DENABLE_USB_MSC=1. It changes what gets COMPILED, so it
# must be set for the build this script runs, not just for the upload.
#
# The serial console stays on UART0, so flashing and logs are unaffected. Set
# USB_MSC_CDC=1 in the environment as well for a board whose ONLY connection is
# the native USB port — there Serial moves onto a composite CDC+MSC device.
#
# Sharing needs the board's NATIVE USB port (D+/D- on GPIO 19/20) cabled to the
# host. A USB-UART bridge port cannot enumerate a mass-storage device at all.
#
# Examples:
#   ./deploy.sh                          # OV3660 on /dev/ttyACM0
#   ./deploy.sh -p /dev/ttyUSB0          # OV3660 on a different port
#   ./deploy.sh -c OV2640                # OV2640 on /dev/ttyACM0
#   ./deploy.sh -p /dev/ttyUSB0 -c OV2640
#   ./deploy.sh --enable-usb-msc -c OV2640   # also share the SD card over USB

set -euo pipefail

PORT="/dev/ttyACM0"
CAMERA="OV3660"

usage() {
    sed -n '3,36p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

# Accept both flag (-p/-c) and positional (PORT CAMERA) forms.
positional=()
while [[ $# -gt 0 ]]; do
    case "$1" in
        -p|--port)   PORT="$2";   shift 2 ;;
        -c|--camera) CAMERA="$2"; shift 2 ;;
        # Exported, not passed as a build flag: platformio.ini wires
        # scripts/usb_msc_flag.py as a `pre:` extra script on [base], so the
        # knob is read from the environment of the `pio run` below. That is
        # also why it reaches the build even though this script only uploads —
        # `--target upload` compiles first.
        --enable-usb-msc) export USB_MSC=1; shift ;;
        -h|--help)   usage 0 ;;
        -*)          echo "Unknown option: $1" >&2; usage 1 ;;
        *)           positional+=("$1"); shift ;;
    esac
done
[[ ${#positional[@]} -ge 1 ]] && PORT="${positional[0]}"
[[ ${#positional[@]} -ge 2 ]] && CAMERA="${positional[1]}"

# Map the requested camera sensor to its PlatformIO environment.
case "${CAMERA^^}" in
    OV3660) ENV="realhw_ov3660" ;;
    OV2640) ENV="realhw" ;;
    OV5640) ENV="realhw_ov5640" ;;
    *)
        echo "Unsupported camera: '$CAMERA' (expected OV3660, OV2640 or OV5640)" >&2
        exit 1
        ;;
esac

if [[ ! -e "$PORT" ]]; then
    echo "Warning: port '$PORT' not found. Is the board connected?" >&2
fi

msc_note=""
# Also true when USB_MSC=1 came from the caller's environment rather than the
# flag — the banner must describe the build that is actually about to happen.
[[ "${USB_MSC:-0}" != "0" ]] && msc_note=" [USB MSC enabled — USB-OTG mode]"

echo "Flashing env '$ENV' (camera ${CAMERA^^}) to $PORT ...$msc_note"
# -d, like build.sh does: pio resolves platformio.ini from the CWD, so without
# this the script only works when invoked from esp32-s3/. `./build.sh esp32-s3
# --deploy` from the repo root calls us with the root as CWD and died on
# "NotPlatformIOProjectError" after a successful build — i.e. it reported the
# firmware as built and silently never flashed it.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec pio run -d "$SCRIPT_DIR" -e "$ENV" --target upload --upload-port "$PORT"
