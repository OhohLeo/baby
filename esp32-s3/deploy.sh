#!/usr/bin/env bash
#
# Flash the firmware to a connected ESP32-S3 board.
#
# Usage:
#   ./deploy.sh [-p PORT] [-c CAMERA]
#   ./deploy.sh [PORT] [CAMERA]
#
# Options:
#   -p, --port    Serial upload port      (default: /dev/ttyACM0)
#   -c, --camera  Camera sensor to build  (default: OV3660)
#   -h, --help    Show this help and exit
#
# Supported cameras map to PlatformIO envs (see platformio.ini):
#   OV3660 -> realhw_ov3660
#   OV2640 -> realhw
#
# Examples:
#   ./deploy.sh                          # OV3660 on /dev/ttyACM0
#   ./deploy.sh -p /dev/ttyUSB0          # OV3660 on a different port
#   ./deploy.sh -c OV2640                # OV2640 on /dev/ttyACM0
#   ./deploy.sh -p /dev/ttyUSB0 -c OV2640

set -euo pipefail

PORT="/dev/ttyACM0"
CAMERA="OV3660"

usage() {
    sed -n '3,22p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

# Accept both flag (-p/-c) and positional (PORT CAMERA) forms.
positional=()
while [[ $# -gt 0 ]]; do
    case "$1" in
        -p|--port)   PORT="$2";   shift 2 ;;
        -c|--camera) CAMERA="$2"; shift 2 ;;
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
    *)
        echo "Unsupported camera: '$CAMERA' (expected OV3660 or OV2640)" >&2
        exit 1
        ;;
esac

if [[ ! -e "$PORT" ]]; then
    echo "Warning: port '$PORT' not found. Is the board connected?" >&2
fi

echo "Flashing env '$ENV' (camera ${CAMERA^^}) to $PORT ..."
# -d, like build.sh does: pio resolves platformio.ini from the CWD, so without
# this the script only works when invoked from esp32-s3/. `./build.sh esp32-s3
# --deploy` from the repo root calls us with the root as CWD and died on
# "NotPlatformIOProjectError" after a successful build — i.e. it reported the
# firmware as built and silently never flashed it.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec pio run -d "$SCRIPT_DIR" -e "$ENV" --target upload --upload-port "$PORT"
