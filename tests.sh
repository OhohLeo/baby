#!/usr/bin/env bash
#
# Top-level test runner. Wraps the dockerized test stacks so they reproduce
# identically locally and in CI.
#
#   ./tests.sh e2e                          - run all Playwright E2E tests
#   ./tests.sh e2e tests/app.spec.ts:4      - run a single test by path:line
#   ./tests.sh e2e "app loads"              - run tests matching a grep pattern
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="$SCRIPT_DIR/docker-compose.yml"
MODE="${1:-}"
TEST_FILTER="${2:-}"

info() { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error() { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

e2e() {
    if [[ -n "$TEST_FILTER" ]]; then
        info "Running single E2E test: $TEST_FILTER"
    else
        info "Running ESP32 E2E tests: Device connectivity via Wi-Fi HTTP (Playwright + Prism mock)..."
    fi

    local code=0

    if [[ -n "$TEST_FILTER" ]]; then
        docker compose -f "$COMPOSE_FILE" --profile e2e up --build -d prism ui-e2e || code=$?
        if [[ $code -ne 0 ]]; then
            error "Failed to start dependencies"
            docker compose -f "$COMPOSE_FILE" --profile e2e down -v --remove-orphans || true
            return $code
        fi
        docker compose -f "$COMPOSE_FILE" run --rm --build esp32-e2e \
            npx playwright test --reporter=list "$TEST_FILTER" || code=$?
    else
        docker compose -f "$COMPOSE_FILE" --profile e2e up \
            --build --abort-on-container-exit --exit-code-from esp32-e2e || code=$?
    fi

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
    e2e) e2e ;;
    *)
        error "Unknown mode: $MODE"
        echo "Usage: $0 {e2e} [test-filter]"
        echo "  e2e                          - Run all Playwright E2E tests"
        echo "  e2e tests/app.spec.ts:4      - Run a single test by path:line"
        echo "  e2e \"app loads\"              - Run tests matching a grep pattern"
        exit 1
        ;;
esac
