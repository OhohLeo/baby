#!/usr/bin/env bash
#
# Top-level test runner. Wraps the dockerized stacks so they reproduce
# identically locally and in CI.
#
#   ./tests.sh local   - run the UI + Mockoon mock (local dev)
#   ./tests.sh e2e     - run Playwright E2E tests (Expo web + Prism)
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="$SCRIPT_DIR/docker-compose.yml"
MODE="${1:-}"

info() { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error() { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

local_mode() {
    info "Starting local dev stack (UI + Mockoon)..."
    info "Services will remain running. Press Ctrl+C to stop."
    docker compose -f "$COMPOSE_FILE" --profile local up --build
}

e2e() {
    info "Building and running the E2E stack (Expo web + Prism + Playwright)..."
    local code=0
    docker compose -f "$COMPOSE_FILE" --profile e2e up \
        --build --abort-on-container-exit --exit-code-from e2e || code=$?

    info "Tearing down the E2E stack..."
    docker compose -f "$COMPOSE_FILE" --profile e2e down -v --remove-orphans || true

    if [[ $code -eq 0 ]]; then
        success "E2E suite passed"
    else
        error "E2E suite failed (exit $code)"
    fi
    return $code
}

case "$MODE" in
    local) local_mode ;;
    e2e) e2e ;;
    *)
        error "Unknown mode: $MODE"
        echo "Usage: $0 {local|e2e}"
        echo "  local - Run the UI + Mockoon mock (local dev)"
        echo "  e2e   - Run Playwright E2E tests (Expo web + Prism)"
        exit 1
        ;;
esac
