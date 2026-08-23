#!/usr/bin/env bash
#
# Build the ESP32-S3 firmware and (optionally) flash it to a connected board.
#
# Compiles the main firmware only. Test suites are compiled separately
# (see ./test.sh). With --deploy, flashes the firmware to the first detected
# ESP32-S3 serial port by shelling out to the existing ./deploy.sh.
#
# Usage:
#   ./build.sh                          # build firmware, no flash
#   ./build.sh build                    #   "   (explicit form)
#   ./build.sh wokwi                    # build wokwi env firmware
#   ./build.sh --deploy                 # build realhw + flash if a board is
#                                       #   detected on /dev/ttyACM* or /dev/ttyUSB*
#   ./build.sh --deploy -p /dev/ttyUSB0 # same, override port
#   ./build.sh --deploy -c OV2640       # same, override camera (maps to env)
#   ./build.sh --deploy -c OV2640 -p /dev/ttyUSB0
#   ./build.sh --enable-usb-msc --deploy -c OV2640   # + USB SD-card sharing
#   ./build.sh -h | --help
#
# Notes:
#   --deploy requires a real-hardware env (default realhw). It is silently
#   skipped for the wokwi env (simulator-only) and when no board is detected.
#
#   --enable-usb-msc sets USB_MSC=1 for BOTH the build below and the forwarded
#   deploy.sh, so the firmware that is compiled is the one that gets flashed.
#   It builds in USB-OTG mode (-DARDUINO_USB_MODE=0 -DENABLE_USB_MSC=1); see
#   scripts/usb_msc_flag.py and deploy.sh --help for the details and caveats.
#   Not meaningful for the wokwi env, which has no USB device model.
#
# Run from the repo root as `./build.sh esp32-s3`, or directly from
# esp32-s3/ as `./build.sh`.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

info()    { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error()   { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

usage() {
    sed -n '3,29p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

# Parse args. A leading bare token is the PlatformIO env (e.g. wokwi).
# --deploy enables flashing; -p/-c are forwarded to deploy.sh.
ENV=""
DEPLOY=0
PORT=""
CAMERA=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        -h|--help) usage 0 ;;
        --deploy)  DEPLOY=1; shift ;;
        -p|--port)   PORT="$2";   shift 2 ;;
        -c|--camera) CAMERA="$2"; shift 2 ;;
        # Exported so it reaches BOTH `pio run` below and the deploy.sh child
        # (which compiles again via --target upload). Setting it on only one of
        # them would build one firmware and flash a different one.
        --enable-usb-msc) export USB_MSC=1; shift ;;
        build)     ENV=""; shift ;;  # explicit "build only" — use default_envs
        wokwi|realhw|realhw_ov3660|realhw_ov5640)
                   ENV="$1"; shift ;;
        *)         error "Unknown option: $1"; usage 1 ;;
    esac
done

# Detect a connected ESP32-S3 serial port. Echoes the port path, empty if none.
_detect_esp32_port() {
    pio device list 2>/dev/null | grep -Eo "^/dev/(ttyACM|ttyUSB)[0-9]+" | head -n1
}

env_flag=""
if [[ -n "$ENV" ]]; then
    env_flag="-e $ENV"
fi

# The simulator has no USB device model, and the wokwi env builds with -Werror
# over code that can never run there. Drop the knob rather than produce a
# simulator firmware carrying a USB stack nobody asked for.
if [[ "$ENV" == "wokwi" && "${USB_MSC:-0}" != "0" ]]; then
    info "--enable-usb-msc ignored for wokwi env (simulator has no USB device model)."
    unset USB_MSC
fi

info "Building main firmware..."
pio run -d "$SCRIPT_DIR" $env_flag
success "Main firmware built"

if [[ "$DEPLOY" -eq 0 ]]; then
    exit 0
fi

if [[ "$ENV" == "wokwi" ]]; then
    info "--deploy ignored for wokwi env (simulator-only)."
    exit 0
fi

# Resolve port: explicit -p wins, else auto-detect, else fallback to default.
if [[ -z "$PORT" ]]; then
    PORT="$(_detect_esp32_port)"
    if [[ -z "$PORT" ]]; then
        PORT="/dev/ttyACM0"
    fi
fi

# Map camera to env (mirrors deploy.sh).
if [[ -z "$CAMERA" ]]; then
    CAMERA="OV3660"
fi
case "${CAMERA^^}" in
    OV3660) DEPLOY_ENV="realhw_ov3660" ;;
    OV2640) DEPLOY_ENV="realhw" ;;
    OV5640) DEPLOY_ENV="realhw_ov5640" ;;
    *)
        error "Unsupported camera: '$CAMERA' (expected OV3660, OV2640 or OV5640)"
        exit 1
        ;;
esac

if [[ ! -e "$PORT" ]]; then
    info "No ESP32-S3 detected at $PORT; firmware left built (not flashed)."
    exit 0
fi

info "Deploying env '$DEPLOY_ENV' (camera ${CAMERA^^}) to $PORT ..."
"$SCRIPT_DIR/deploy.sh" -p "$PORT" -c "$CAMERA"
success "Firmware deployed to $PORT"