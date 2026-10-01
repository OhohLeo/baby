#!/usr/bin/env bash
# Compatibility entry point: build.sh owns platform selection and flashing.
# Preferred: ./build.sh --platform dev|poc|wokwi --deploy [options]
# Legacy: ./deploy.sh [PORT] [CAMERA]
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
args=()
if [[ $# -gt 0 && "$1" != -* ]]; then
    args+=(--port "$1")
    shift
    if [[ $# -gt 0 && "$1" != -* ]]; then
        args+=(--camera "$1")
        shift
    fi
fi
exec "$SCRIPT_DIR/build.sh" --deploy "${args[@]}" "$@"
