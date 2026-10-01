#!/usr/bin/env bash
#
# Top-level build dispatcher for the baby monorepo.
#
# Builds one or both deployable artifacts, and optionally deploys them to
# whatever devices are connected (silently skips targets with no device).
#
#   ui          Expo Android release APK       (ui/build.sh)
#   esp32-s3    ESP32-S3 firmware              (esp32-s3/build.sh)
#
# Usage:
#   ./build.sh                          # build both (ui, then esp32-s3), no deploy
#   ./build.sh --deploy                 # build both + deploy to connected devices
#   ./build.sh ui                       # build only the Android APK (no install)
#   ./build.sh ui --deploy               # build APK + adb install if device connected
#   ./build.sh ui --no-install           # DEPRECATED no-op (kept for back-compat)
#   ./build.sh esp32-s3                  # build only the ESP32-S3 firmware
#   ./build.sh --platform poc --deploy  # ESP32 only, Waveshare POC
#   ./build.sh esp32-s3 --platform dev --deploy -c OV2640
#   ./build.sh --help
#
# --deploy may appear before or after the target name. Extra args after the
# target name are forwarded to the per-target build script.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

info()    { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error()   { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

usage() {
    # Extract the comment block header (lines 3-20) as the help text.
    sed -n '3,/^set -/p' "$0" | sed '$d;s/^# \{0,1\}//'
    exit "${1:-0}"
}

build_ui() {
    info "Building UI (Expo Android release APK)..."
    "$SCRIPT_DIR/ui/build.sh" "$@"
    # Don't crow about completion if the user just asked for help.
    for a in "$@"; do [[ "$a" == "-h" || "$a" == "--help" ]] && return 0; done
    success "UI build complete."
}

build_esp32() {
    info "Building ESP32-S3 firmware..."
    "$SCRIPT_DIR/esp32-s3/build.sh" "$@"
    for a in "$@"; do [[ "$a" == "-h" || "$a" == "--help" ]] && return 0; done
    success "ESP32-S3 build complete."
}

# Strip a leading --deploy from anywhere in $@ and remember it. The remaining
# args are dispatched as before, with --deploy appended to each per-target
# invocation so it lands on the per-target build scripts.
DEPLOY=0
ARGS=()
for a in "$@"; do
    if [[ "$a" == "--deploy" ]]; then
        DEPLOY=1
    else
        ARGS+=("$a")
    fi
done
set -- "${ARGS[@]}"

TARGET="${1:-}"
if [[ "$TARGET" == "-h" || "$TARGET" == "--help" ]]; then
    usage 0
fi

case "$TARGET" in
    --platform|-b)
        [[ "$DEPLOY" -eq 1 ]] && set -- "$@" --deploy
        build_esp32 "$@"
        ;;
    "")
        if [[ "$DEPLOY" -eq 1 ]]; then
            build_ui --deploy
            build_esp32 --deploy
        else
            build_ui
            build_esp32
        fi
        ;;
    ui)
        shift
        [[ "$DEPLOY" -eq 1 ]] && set -- "$@" --deploy
        build_ui "$@"
        ;;
    esp32-s3)
        shift
        [[ "$DEPLOY" -eq 1 ]] && set -- "$@" --deploy
        build_esp32 "$@"
        ;;
    *)
        error "Unknown target: '$TARGET'"
        error "Valid targets: ui | esp32-s3 (or empty for both)."
        usage 1
        ;;
esac
