#!/usr/bin/env bash
#
# Top-level test runner. Wraps the dockerized test stacks so they reproduce
# identically locally and in CI.
#
#   ./tests.sh e2e web                          - run Playwright E2E tests (Docker)
#   ./tests.sh e2e android                      - run Maestro E2E flows (host + ADB device)
#   ./tests.sh e2e                              - run both web and android
#   ./tests.sh e2e web tests/app.spec.ts:4      - run a single web test by path:line
#   ./tests.sh e2e web "app loads"              - run web tests matching a grep pattern
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="$SCRIPT_DIR/docker-compose.yml"
MODE="${1:-}"
TARGET="${2:-}"
TEST_FILTER="${3:-}"

info() { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error() { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

e2e_web() {
    if [[ -n "$TEST_FILTER" ]]; then
        info "Running single web E2E test: $TEST_FILTER"
    else
        info "Running web E2E tests: Playwright + Prism mock..."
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

    info "Tearing down the web E2E stack..."
    docker compose -f "$COMPOSE_FILE" --profile e2e down -v --remove-orphans || true

    if [[ $code -eq 0 ]]; then
        success "Web E2E suite passed"
    else
        error "Web E2E suite failed (exit $code)"
    fi
    return $code
}

e2e_android() {
    info "Running Android E2E flows: Maestro on physical device..."

    if ! adb devices | grep -q "device$"; then
        error "No ADB device connected"
        return 1
    fi

    local flows_dir="$SCRIPT_DIR/ui/tests/e2e/android/flows"
    if [[ ! -d "$flows_dir" ]]; then
        error "Android flows directory not found: $flows_dir"
        return 1
    fi

    # The app follows the device's system locale (expo-localization). To keep
    # text/label assertions deterministic regardless of the device's language,
    # pin the app to English for the run. Per-app locales require Android 13+
    # (API 33); if unsupported we fall back to whatever the device is set to.
    local app_id="com.anonymous.ui"
    local locale_pinned=0
    if adb shell cmd locale set-app-locales "$app_id" --locales en >/dev/null 2>&1; then
        locale_pinned=1
        info "Pinned $app_id locale to 'en' for deterministic assertions"
    else
        info "Could not pin per-app locale (needs Android 13+); assuming device locale is English"
    fi

    local code=0
    maestro test "$flows_dir" || code=$?

    # Restore the app to the system default locale.
    if [[ $locale_pinned -eq 1 ]]; then
        adb shell cmd locale set-app-locales "$app_id" --locales "" >/dev/null 2>&1 || true
    fi

    if [[ $code -eq 0 ]]; then
        success "Android E2E suite passed"
    else
        error "Android E2E suite failed (exit $code)"
    fi
    return $code
}

e2e() {
    case "$TARGET" in
        web)
            e2e_web
            ;;
        android)
            e2e_android
            ;;
        "")
            info "Running both web and Android E2E suites..."
            local web_code=0
            local android_code=0
            e2e_web || web_code=$?
            e2e_android || android_code=$?
            if [[ $web_code -ne 0 || $android_code -ne 0 ]]; then
                error "One or more E2E suites failed (web: $web_code, android: $android_code)"
                return 1
            fi
            success "All E2E suites passed"
            ;;
        *)
            error "Unknown E2E target: $TARGET"
            echo "Usage: $0 e2e {web|android} [test-filter]"
            return 1
            ;;
    esac
}

case "$MODE" in
    e2e) e2e ;;
    *)
        error "Unknown mode: $MODE"
        echo "Usage: $0 {e2e} [target] [test-filter]"
        echo "  e2e web                          - Run Playwright E2E tests (Docker)"
        echo "  e2e android                      - Run Maestro E2E flows (host + ADB device)"
        echo "  e2e                              - Run both web and android"
        echo "  e2e web tests/app.spec.ts:4      - Run a single web test by path:line"
        echo "  e2e web \"app loads\"              - Run web tests matching a grep pattern"
        exit 1
        ;;
esac
