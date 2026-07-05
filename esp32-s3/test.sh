#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="${1:-build}"

info() { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error() { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

build() {
    local env="${1:-}"
    local env_flag=""
    if [[ -n "$env" ]]; then
        env_flag="-e $env"
    fi

    info "Building main firmware..."
    pio run -d "$SCRIPT_DIR" $env_flag
    success "Main firmware built"

    info "Building test suites..."
    pio test -d "$SCRIPT_DIR" $env_flag --without-testing --without-uploading
    success "All test suites compiled"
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

    # Resolve which marker filter to apply.
    local pytest_marker=""
    case "$kind" in
        simulate)
            info "E2E mode: simulate (Wokwi serial only — no hardware required)"
            pytest_marker='-m not bleak'
            ;;
        real)
            info "E2E mode: real (bleak real-hardware witnesses only)"
            if [[ -z "$hw_port" ]]; then
                error "No ESP32-S3 hardware detected (no /dev/ttyACM* or /dev/ttyUSB*)."
                error "Connect the device first, or run '$0 e2e simulate' for Wokwi-only tests."
                return 1
            fi
            info "ESP32-S3 detected on $hw_port"
            pytest_marker='-m bleak'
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

    info "Installing E2E test dependencies..."
    pip3 install -q -r "$SCRIPT_DIR/tests/e2e/requirements.txt"
    success "Dependencies installed"

    info "Running E2E test suite (kind=$kind)..."
    python3 -m pytest "$SCRIPT_DIR/tests/e2e/" -v --tb=short $pytest_marker
    success "E2E tests passed (kind=$kind)"
}

all() {
    info "Running full CI gate..."
    build
    lint
    success "All checks passed"
}

case "$MODE" in
    build) build "${2:-}" ;;
    run) run ;;
    lint) lint ;;
    e2e) e2e "${2:-both}" ;;
    all) all ;;
    *)
        error "Unknown mode: $MODE"
        echo "Usage: $0 {build|run|lint|e2e|all} [arg]"
        echo "  build - Compile firmware and tests (default)"
        echo "  run   - Upload firmware to hardware"
        echo "  lint  - Run static analysis (fail on HIGH defects)"
        echo "  e2e   - Run E2E tests. Sub-mode (2nd arg):"
        echo "           simulate - Wokwi serial tests only (no hardware needed)"
        echo "           real     - bleak real-hardware witnesses only (needs ESP32-S3)"
        echo "           both     - simulate + real (default; needs ESP32-S3)"
        echo "  all   - Build + lint (full CI gate)"
        echo ""
        echo "Env vars:"
        echo "  SKIP_HARDWARE_E2E=1 - shorthand for 'e2e simulate' (backward-compat)"
        echo "                        (default for 'both': refuse if no ESP32-S3 detected)"
        exit 1
        ;;
esac
