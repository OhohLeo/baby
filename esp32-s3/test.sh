#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="${1:-}"

info() { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error() { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

usage() {
    echo "Usage: $0 {run|lint|unit|e2e|all} [arg]"
    echo "  run   - Upload firmware to hardware"
    echo "  lint  - Run static analysis (fail on HIGH defects)"
    echo "  unit  - Compile the Unity suites (add 'run' to also execute on target)"
    echo "  e2e   - Run E2E tests (sub-mode: simulate|real|both, default both)"
    echo "  all   - Build + lint + compile the unit suites (full CI gate)"
    exit "${1:-0}"
}

run() {
    info "Uploading firmware to hardware..."
    pio run -d "$SCRIPT_DIR" -t upload
    success "Firmware uploaded"
}

lint() {
    info "Running static analysis..."
    pio check -d "$SCRIPT_DIR" --skip-packages --fail-on-defect=high
    success "Lint passed (0 HIGH defects)"
}

# Unit suites (tests/unit/**, Unity on target).
#
# COMPILING them is the part that belongs in CI. `pio run` builds src/ only, so
# for a long time nothing compiled tests/unit at all — and a seam that changed
# under them (the async refactor turned `CaptureOutcome (*)(uint32_t&)` into
# `CaptureOutcome (*)()`) left test_http_server unbuildable with nothing to
# notice. A compile is hardware-free and catches exactly that.
#
# RUNNING them needs a board or Wokwi, so it stays opt-in: `./test.sh unit run`.
#
# Scoped to ONE environment. The four envs differ by camera module and upload
# settings, none of which decides whether a suite compiles — building all four
# multiplies the gate's cost by four and its coverage by nothing.
UNIT_ENV="${UNIT_ENV:-realhw}"

unit() {
    local mode="${1:-compile}"
    if [ "$mode" = "run" ]; then
        info "Running unit suites on target (env=$UNIT_ENV)..."
        pio test -d "$SCRIPT_DIR" -e "$UNIT_ENV"
        success "Unit suites passed"
        return
    fi
    info "Compiling unit suites (env=$UNIT_ENV, no hardware needed)..."
    pio test -d "$SCRIPT_DIR" -e "$UNIT_ENV" --without-uploading --without-testing
    success "Unit suites compile"
}

# E2E mode selector. Explicitly selects which ESP32-S3 E2E tests to run:
#   simulate - Wokwi-serial tests only (no hardware needed)
#   real     - bleak real-hardware witnesses only (needs ESP32-S3 on
#              /dev/ttyACM* or /dev/ttyUSB*)
#   both     - simulate then real (default; refuses if no hardware for `real`)
# Backward-compat: `SKIP_HARDWARE_E2E=1` maps to `simulate`.
_e2e_kind() {
    local kind="${1:-both}"
    if [[ "${SKIP_HARDWARE_E2E:-}" == "1" || "${SKIP_HARDWARE_E2E:-}" == "true" ]] \
       && [[ "$kind" == "both" ]]; then
        kind="simulate"
    fi
    case "$kind" in
        simulate|real|both) echo "$kind" ;;
        *) return 1 ;;
    esac
}

# Detect a connected ESP32-S3 serial port. Echoes the port path, empty if none.
_detect_esp32_port() {
    pio device list 2>/dev/null | grep -Eo "^/dev/(ttyACM|ttyUSB)[0-9]+" | head -n1
}

e2e() {
    local kind
    kind="$(_e2e_kind "${1:-both}")" || {
        error "Unknown e2e sub-mode: '${1:-}'"
        error "Usage: $0 e2e {simulate|real|both}"
        return 1
    }

    local hw_port=""
    hw_port="$(_detect_esp32_port)"

    # Resolve which marker filter to apply. An array, not a string: the
    # `not bleak` expression is a single -m argument, and an unquoted string
    # would word-split it into `-m not` plus a bogus `bleak` path — pytest then
    # collected nothing and failed with "file or directory not found: bleak".
    local -a pytest_marker=()
    case "$kind" in
        simulate)
            info "E2E mode: simulate (Wokwi serial only — no hardware required)"
            # `usb_msc` joins `bleak` on the deselect list: USB mass storage has
            # no Wokwi device model, and its witnesses additionally need a
            # firmware built with USB_MSC=1.
            pytest_marker=(-m 'not bleak and not usb_msc')
            ;;
        real)
            info "E2E mode: real (bleak real-hardware witnesses only)"
            if [[ -z "$hw_port" ]]; then
                error "No ESP32-S3 hardware detected (no /dev/ttyACM* or /dev/ttyUSB*)."
                error "Connect the device first, or run '$0 e2e simulate' for Wokwi-only tests."
                return 1
            fi
            info "ESP32-S3 detected on $hw_port"
            # The usb_msc witnesses self-skip (with a precise reason) unless the
            # attached board is running a USB_MSC=1 build, so selecting them here
            # is safe on a bench flashed with the default firmware.
            pytest_marker=(-m 'bleak or usb_msc')
            ;;
        both)
            info "E2E mode: both (Wokwi serial + bleak real-hardware witnesses)"
            if [[ -z "$hw_port" ]]; then
                error "No ESP32-S3 hardware detected (no /dev/ttyACM* or /dev/ttyUSB*)."
                error "Either connect the device, or run '$0 e2e simulate' to skip the bleak witnesses."
                return 1
            fi
            info "ESP32-S3 detected on $hw_port"
            ;;
    esac

    info "Building firmware for E2E tests (WOKWI_SIMULATION)..."
    pio run -d "$SCRIPT_DIR" -e wokwi
    success "Firmware built"

    # Interpreter override: E2E_PYTHON names the python used for the pytest
    # suite. Needed because a debug-build CPython (e.g. pyenv X.Y.Z-debug)
    # makes dbus_fast's native unmarshaller die randomly under bleak's BLE
    # churn (EOFError mid-suite, cascading failures) — bench-verified: the
    # same tests are stable on a release-build interpreter.
    local e2e_python="${E2E_PYTHON:-python3}"
    if "$e2e_python" -c 'import sys; sys.exit(0 if hasattr(sys, "gettotalrefcount") else 1)' 2>/dev/null; then
        info "WARNING: $e2e_python is a debug-build CPython — dbus_fast is unstable on it."
        info "         Set E2E_PYTHON to a release-build python if the suite flakes."
    fi

    info "Installing E2E test dependencies..."
    "$e2e_python" -m pip install -q -r "$SCRIPT_DIR/tests/e2e/requirements.txt"
    success "Dependencies installed"

    info "Running E2E test suite (kind=$kind)..."
    "$e2e_python" -m pytest "$SCRIPT_DIR/tests/e2e/" -v --tb=short ${pytest_marker[@]+"${pytest_marker[@]}"}
    success "E2E tests passed (kind=$kind)"
}

all() {
    info "Running full CI gate..."
    "$SCRIPT_DIR/build.sh" build
    lint
    unit compile
    success "All checks passed"
}

case "$MODE" in
    "") usage 1 ;;
    run) run ;;
    lint) lint ;;
    unit) unit "${2:-compile}" ;;
    e2e) e2e "${2:-both}" ;;
    all) all ;;
    *)
        error "Unknown mode: $MODE"
        echo "Usage: $0 {run|lint|e2e|all} [arg]"
        echo "  (Building firmware + test suites is now handled by ./build.sh.)"
        echo "  run   - Upload firmware to hardware"
        echo "  lint  - Run static analysis (fail on HIGH defects)"
        echo "  e2e   - Run E2E tests. Sub-mode (2nd arg):"
        echo "           simulate - Wokwi serial tests only (no hardware needed)"
        echo "           real     - bleak real-hardware witnesses only (needs ESP32-S3)"
        echo "           both     - simulate + real (default; needs ESP32-S3)"
        echo "  all   - Build (via ./build.sh) + lint (full CI gate)"
        echo ""
        echo "Env vars:"
        echo "  SKIP_HARDWARE_E2E=1 - shorthand for 'e2e simulate' (backward-compat)"
        echo "                        (default for 'both': refuse if no ESP32-S3 detected)"
        echo ""
        echo "For firmware + test compilation (with optional flash):"
        echo "  ./build.sh                # build only"
        echo "  ./build.sh --deploy       # build + flash to connected ESP32-S3"
        echo "  ./build.sh --help"
        exit 1
        ;;
esac
