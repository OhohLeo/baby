#!/usr/bin/env bash
#
# Build ESP32 firmware; optionally flash the selected platform.
#
# Usage:
#   ./build.sh --platform dev|poc|wokwi [--deploy] [options]
#   ./build.sh --platform dev --camera OV3660 --deploy --port /dev/ttyUSB0
#   ./build.sh --platform poc --deploy
#   ./build.sh --platform wokwi
#
# Options:
#   -b, --platform NAME  dev (default), poc or wokwi
#   -c, --camera NAME    Dev: OV2640 (default), OV3660, OV5640; POC: OV5640 (default), OV3660
#   -p, --port PATH      Upload port; otherwise detect the first serial device
#   --deploy            Flash after building; Wokwi builds only
#   --enable-usb-msc     Enable USB SD sharing (ignored for Wokwi)
#   --print-env         Print resolved PlatformIO environment without building
#   -h, --help          Show this help
#
# Without a connected board, --deploy leaves the firmware built and skips flash.
# Legacy positional environment names remain accepted for compatibility.
# From the repository root: ./build.sh esp32-s3 --platform poc --deploy
# or ./build.sh --platform poc --deploy.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

usage() { sed -n '3,/^set -/p' "$0" | sed '$d;s/^# \{0,1\}//'; }
fail() { echo "Error: $*" >&2; exit 1; }
require_value() { [[ $# -ge 2 && -n "$2" && "$2" != -* ]] || fail "$1 requires a value"; }
PLATFORM=""
CAMERA=""
PORT=""
DEPLOY=0
PRINT_ENV=0

select_platform() {
    local value="${1,,}"
    [[ -z "$PLATFORM" || "$PLATFORM" == "$value" ]] || fail "Conflicting platforms"
    PLATFORM="$value"
}
select_camera() {
    local value="${1^^}"
    [[ -z "$CAMERA" || "$CAMERA" == "$value" ]] || fail "Conflicting cameras"
    CAMERA="$value"
}
while [[ $# -gt 0 ]]; do
    case "$1" in
        -h|--help) usage; exit 0 ;;
        -b|--platform) require_value "$@"; select_platform "$2"; shift 2 ;;
        -c|--camera) require_value "$@"; select_camera "$2"; shift 2 ;;
        -p|--port) require_value "$@"; PORT="$2"; shift 2 ;;
        --deploy) DEPLOY=1; shift ;;
        --print-env) PRINT_ENV=1; shift ;;
        --enable-usb-msc) export USB_MSC=1; shift ;;
        dev|poc|wokwi) select_platform "$1"; shift ;;
        realhw) select_platform dev; select_camera OV2640; shift ;;
        realhw_ov3660) select_platform dev; select_camera OV3660; shift ;;
        realhw_ov5640) select_platform dev; select_camera OV5640; shift ;;
        build) shift ;;
        *) fail "Unknown option: $1" ;;
    esac
done
PLATFORM="${PLATFORM:-dev}"
case "$PLATFORM" in
    dev)
        CAMERA="${CAMERA:-OV2640}"
        case "$CAMERA" in
            OV2640) ENV=dev ;;
            OV3660) ENV=realhw_ov3660 ;;
            OV5640) ENV=realhw_ov5640 ;;
            *) fail "Unsupported Dev camera: $CAMERA" ;;
        esac ;;
    poc)
        CAMERA="${CAMERA:-OV5640}"
        case "$CAMERA" in
            OV5640) ENV=poc ;;
            OV3660) ENV=poc_ov3660 ;;
            *) fail "Unsupported POC camera: $CAMERA (expected OV5640 or OV3660)" ;;
        esac ;;
    wokwi)
        [[ -z "$CAMERA" ]] || fail "--camera is not supported for Wokwi"
        ENV=wokwi ;;
    *) fail "Unsupported platform: $PLATFORM (expected dev, poc or wokwi)" ;;
esac
if [[ "$PRINT_ENV" -eq 1 ]]; then
    printf '%s\n' "$ENV"
    exit 0
fi
if [[ "$PLATFORM" == wokwi && "${USB_MSC:-0}" != 0 ]]; then
    echo "USB MSC ignored for Wokwi (no USB device model)."
    unset USB_MSC
fi
build_only() {
    echo "Building platform $PLATFORM (env=$ENV)..."
    pio run -d "$SCRIPT_DIR" -e "$ENV"
}
[[ "$DEPLOY" -eq 1 ]] || { build_only; exit 0; }
if [[ "$PLATFORM" == wokwi ]]; then
    build_only
    echo "--deploy: Wokwi is simulator-only; firmware built, no hardware flashed."
    exit 0
fi
if [[ -z "$PORT" ]]; then
    PORT="$(pio device list 2>/dev/null | awk '/^\/dev\/(ttyACM|ttyUSB)[0-9]+/ && !found { print $1; found=1 }' || true)"
fi
if [[ -z "$PORT" || ! -e "$PORT" ]]; then
    build_only
    echo "No board detected${PORT:+ at $PORT}; firmware built, flash skipped."
    exit 0
fi
# One pio invocation: the upload target builds first, and even a no-op
# PlatformIO build costs ~100 s here (LDF scan + SCons up-to-date checks).
echo "Building and flashing platform $PLATFORM (env=$ENV) to $PORT..."
pio run -d "$SCRIPT_DIR" -e "$ENV" --target upload --upload-port "$PORT"
echo "Firmware deployed to $PORT"
