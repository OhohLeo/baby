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

e2e() {
    info "Building firmware for E2E tests (WOKWI_SIMULATION)..."
    pio run -d "$SCRIPT_DIR" -e wokwi
    success "Firmware built"

    info "Installing E2E test dependencies..."
    pip3 install -q -r "$SCRIPT_DIR/tests/e2e/requirements.txt"
    success "Dependencies installed"

    info "Running E2E test suite..."
    python3 -m pytest "$SCRIPT_DIR/tests/e2e/" -v --tb=short
    success "E2E tests passed"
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
    e2e) e2e ;;
    all) all ;;
    *)
        error "Unknown mode: $MODE"
        echo "Usage: $0 {build|run|lint|e2e|all} [env]"
        echo "  build - Compile firmware and tests (default)"
        echo "  run   - Upload firmware to hardware"
        echo "  lint  - Run static analysis (fail on HIGH defects)"
        echo "  e2e   - Run E2E tests via Wokwi CLI"
        echo "  all   - Build + lint (full CI gate)"
        echo "  [env] - Optional environment (wokwi or realhw)"
        exit 1
        ;;
esac
