#!/usr/bin/env bash
#
# Top-level test runner. Wraps the dockerized test stacks so they reproduce
# identically locally and in CI.
#
#   ./tests.sh e2e web                          - run Playwright E2E tests (Docker)
#   ./tests.sh e2e android                      - run Maestro E2E flows (host + ADB device)
#   ./tests.sh e2e esp32                        - run ESP32-S3 E2E tests (Wokwi + bleak)
#   ./tests.sh e2e esp32 simulate               - Wokwi-serial E2E only (no hardware)
#   ./tests.sh e2e esp32 real                   - bleak real-hardware E2E only
#   ./tests.sh e2e                              - run web, android and esp32 (both)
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

    # Only the known filters are accepted. Anything else used to fall through to
    # "run the whole suite", which reads as a pass for a test that never ran.
    case "$TEST_FILTER" in
        "") ;;
        *)
            error "Unknown android test filter: '$TEST_FILTER' (expected nothing)"
            return 1
            ;;
    esac

    if [[ "${SKIP_HARDWARE_E2E:-}" == "1" || "${SKIP_HARDWARE_E2E:-}" == "true" ]]; then
        info "SKIP_HARDWARE_E2E=1 set — Android (real-hardware) E2E suite skipped"
        success "Android E2E suite skipped (SKIP_HARDWARE_E2E=1)"
        return 0
    fi

    # Every bare `adb` call below silently fails with "more than one device"
    # when two are attached — and most are `|| true`, so the run would proceed
    # on an unprepared phone. Resolve to exactly one serial up front and export
    # ANDROID_SERIAL so every adb call in this script inherits it.
    local adb_serials
    adb_serials="$(adb devices | awk '$2 == "device" {print $1}')"
    local device_count
    device_count="$(grep -c . <<<"$adb_serials" || true)"
    if [[ "$device_count" -eq 0 ]]; then
        error "No ADB device connected"
        error "Either connect the device, or skip hardware tests with:"
        error "    SKIP_HARDWARE_E2E=1 $0 e2e android"
        return 1
    fi
    if [[ "$device_count" -gt 1 && -z "${ANDROID_SERIAL:-}" ]]; then
        error "More than one ADB device attached and ANDROID_SERIAL is not set:"
        printf '%s\n' "$adb_serials" >&2
        error "Set ANDROID_SERIAL=<serial> to pick one"
        return 1
    fi
    if [[ -z "${ANDROID_SERIAL:-}" ]]; then
        export ANDROID_SERIAL="$adb_serials"
    fi
    info "Using ADB device: $ANDROID_SERIAL"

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
    # bluetooth-permission.yaml asserts the PermissionBanner, which only
    # renders while the runtime permissions are NOT granted. Grants persist
    # across `adb install -r`, so revoke them for a deterministic state
    # (revoking kills the app process — flows launchApp anyway).
    for perm in android.permission.BLUETOOTH_SCAN \
                android.permission.BLUETOOTH_CONNECT \
                android.permission.ACCESS_FINE_LOCATION \
                android.permission.NEARBY_WIFI_DEVICES; do
        adb shell pm revoke "$app_id" "$perm" >/dev/null 2>&1 || true
    done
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

e2e_esp32() {
    # 3rd arg (`TEST_FILTER`) is reused as the esp32 e2e sub-mode:
    # simulate | real | both (default). Honors SKIP_HARDWARE_E2E=1
    # (maps to `simulate` inside esp32-s3/test.sh).
    local sub="${TEST_FILTER:-both}"
    if [[ "${SKIP_HARDWARE_E2E:-}" == "1" || "${SKIP_HARDWARE_E2E:-}" == "true" ]] \
       && [[ "$sub" == "both" ]]; then
        sub="simulate"
    fi

    info "Running ESP32-S3 E2E tests (sub-mode: $sub)..."
    local esp_test="$SCRIPT_DIR/esp32-s3/test.sh"
    if [[ ! -x "$esp_test" ]]; then
        error "ESP32-S3 test runner not found: $esp_test"
        return 1
    fi
    "$esp_test" e2e "$sub"
}

e2e() {
    case "$TARGET" in
        web)
            e2e_web
            ;;
        android)
            e2e_android
            ;;
        esp32)
            e2e_esp32
            ;;
        "")
            info "Running web, Android and ESP32-S3 E2E suites..."
            local web_code=0
            local android_code=0
            local esp32_code=0
            e2e_web || web_code=$?
            e2e_android || android_code=$?
            e2e_esp32 || esp32_code=$?
            if [[ $web_code -ne 0 || $android_code -ne 0 || $esp32_code -ne 0 ]]; then
                error "One or more E2E suites failed (web: $web_code, android: $android_code, esp32: $esp32_code)"
                return 1
            fi
            success "All E2E suites passed"
            ;;
        *)
            error "Unknown E2E target: $TARGET"
            echo "Usage: $0 e2e {web|android|esp32} [test-filter|simulate|real|both]"
            return 1
            ;;
    esac
}

case "$MODE" in
    e2e) e2e ;;
    *)
        error "Unknown mode: $MODE"
        echo "Usage: $0 {e2e} [target] [filter-or-submode]"
        echo "  e2e web                          - Run Playwright E2E tests (Docker)"
        echo "  e2e android                      - Run Maestro E2E flows (host + ADB device)"
        echo "  e2e esp32                        - Run ESP32-S3 E2E (Wokwi + bleak; both)"
        echo "  e2e esp32 simulate               - Wokwi-serial E2E only (no hardware)"
        echo "  e2e esp32 real                   - bleak real-hardware E2E only"
        echo "  e2e                              - Run web, android and esp32 (both)"
        echo "  e2e web tests/app.spec.ts:4      - Run a single web test by path:line"
        echo "  e2e web \"app loads\"              - Run web tests matching a grep pattern"
        echo ""
        echo "Env vars:"
        echo "  SKIP_HARDWARE_E2E=1 - skip the real-hardware E2E suites (android + esp32 'real')"
        echo "                        (default: refuse to run if no hardware detected)"
        echo "  ANDROID_SERIAL=...  - pick the ADB device when several are attached"
        echo "                        (required then; exported automatically when one)."
        exit 1
        ;;
esac
