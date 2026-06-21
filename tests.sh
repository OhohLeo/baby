#!/usr/bin/env bash
#
# Top-level test runner. Currently wraps the dockerized E2E stack so it reproduces
# identically locally and in CI.
#
#   ./tests.sh e2e   - run the contract-driven E2E suite via docker compose
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="$SCRIPT_DIR/docker-compose.e2e.yml"
MODE="${1:-e2e}"

info() { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error() { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

e2e() {
    info "Building and running the E2E stack (Prism + Pytest)..."
    local code=0
    docker compose -f "$COMPOSE_FILE" up \
        --build --abort-on-container-exit --exit-code-from e2e || code=$?

    info "Tearing down the E2E stack..."
    docker compose -f "$COMPOSE_FILE" down -v --remove-orphans || true

    if [[ $code -eq 0 ]]; then
        success "E2E suite passed"
    else
        error "E2E suite failed (exit $code)"
    fi
    return $code
}

case "$MODE" in
    e2e) e2e ;;
    *)
        error "Unknown mode: $MODE"
        echo "Usage: $0 {e2e}"
        echo "  e2e - Run the contract-driven E2E suite via docker compose"
        exit 1
        ;;
esac
