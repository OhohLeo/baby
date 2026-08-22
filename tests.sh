#!/usr/bin/env bash
#
# Top-level test runner. Wraps the dockerized test stacks so they reproduce
# identically locally and in CI.
#
#   ./tests.sh e2e web                          - run Playwright E2E tests (Docker)
#   ./tests.sh e2e android                      - run Maestro E2E flows (host + ADB device)
#   ./tests.sh e2e android wifi-ap              - Wi-Fi SoftAP + photo journey (ESP32 + phone)
#   WIFI_AP_JOIN=adb ./tests.sh e2e android wifi-ap  - same, but tests.sh joins the
#                                                 AP over adb instead of the app
#                                                 joining it itself (firmware-only
#                                                 regression path)
#   WIFI_AP_FALLBACK=1 ./tests.sh e2e android wifi-ap - after a green journey,
#                                                 background the app and prove the
#                                                 AP idle timeout restores BLE
#                                                 advertising (adds ~3-10 min;
#                                                 app-join mode only; replaces the
#                                                 default return-to-Bluetooth leg)
#   WIFI_AP_RETURN=0 ./tests.sh e2e android wifi-ap - skip the default closing leg
#                                                 where the app switches back to
#                                                 Bluetooth via POST /bluetooth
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
        ""|wifi-ap) ;;
        *)
            error "Unknown android test filter: '$TEST_FILTER' (expected nothing or 'wifi-ap')"
            return 1
            ;;
    esac

    if [[ "${SKIP_HARDWARE_E2E:-}" == "1" || "${SKIP_HARDWARE_E2E:-}" == "true" ]]; then
        # An explicit wifi-ap invocation is a request to run THE hardware
        # journey; skipping it with a green [PASS] is exactly the silent
        # non-run this suite exists to prevent.
        if [[ "$TEST_FILTER" == "wifi-ap" ]]; then
            error "SKIP_HARDWARE_E2E=1 conflicts with an explicit 'wifi-ap' run — unset one"
            return 1
        fi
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
    if [[ "$TEST_FILTER" == "wifi-ap" ]]; then
        e2e_android_wifi_ap "$flows_dir" || code=$?
    else
        # bluetooth-permission.yaml asserts the PermissionBanner, which only
        # renders while the runtime permissions are NOT granted. Grants persist
        # across `adb install -r`, so revoke them for a deterministic state
        # (revoking kills the app process — flows launchApp anyway). The
        # wifi-ap path is excluded: it needs the grants and pre-grants its own.
        for perm in android.permission.BLUETOOTH_SCAN \
                    android.permission.BLUETOOTH_CONNECT \
                    android.permission.ACCESS_FINE_LOCATION \
                    android.permission.NEARBY_WIFI_DEVICES; do
            adb shell pm revoke "$app_id" "$perm" >/dev/null 2>&1 || true
        done
        # The `wifi-ap` flows need real hardware (an ESP32 in AP mode) and a
        # phone joined to its hotspot; the sub-flows are also half-journeys that
        # only compose via wifi-ap-journey.yaml. Running any of them here fails.
        maestro test --exclude-tags wifi-ap "$flows_dir" || code=$?
    fi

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

# Wi-Fi SoftAP journey: BLE -> START_AP -> phone joins the AP -> capture a photo
# and fetch it back over HTTP. Split across two Maestro flows because Maestro
# cannot join a Wi-Fi network; the join is the adb step between them.
#
# Phone state is mutated (mobile data, captive-portal probe, Wi-Fi) and restored
# by a trap so a failed flow still leaves the device as it was found.
# State the teardown needs. Script-scope on purpose: a `trap ... RETURN` set
# inside a function is NOT cleared when that function returns, so it fires again
# on the caller's return — a second teardown, by which point any `local` it read
# is gone and `set -u` aborts the script. Explicit call, explicit scope.
WIFI_AP_PRIOR_WIFI=""
WIFI_AP_PRIOR_PORTAL=""
WIFI_AP_PRIOR_LOCATION=""
WIFI_AP_SERIAL_LOG=""
WIFI_AP_LOG_PID=""
WIFI_AP_SSID="baby"

# How the phone gets onto the SoftAP.
#
#   app - the APP joins it, via WifiNetworkSpecifier + requestNetwork +
#         bindProcessToNetwork. This is what a real user does, and the only mode
#         that exercises the code path shipped to them. Needs Maestro to tap the
#         platform consent dialog (wifi-ap-dialog.yaml).
#   adb - tests.sh joins it with `cmd wifi connect-network`, as the primary
#         association. Predates the in-app join and is KEPT deliberately: it
#         exercises the firmware side of the journey without depending on the
#         consent dialog, so a firmware regression stays diagnosable even when
#         the app-side join is broken (or vice versa).
#
# The two modes need genuinely different phone preparation — see the branches in
# _e2e_android_wifi_ap_run. Notably, `app` mode leaves mobile data ON: making the
# run succeed with a competing default route is the whole point of binding the
# process to the AP network, so disabling data would hide a regression.
WIFI_AP_JOIN="${WIFI_AP_JOIN:-app}"
if [[ "$WIFI_AP_JOIN" != "app" && "$WIFI_AP_JOIN" != "adb" ]]; then
    error "WIFI_AP_JOIN must be 'app' or 'adb' (got '$WIFI_AP_JOIN')"
    exit 1
fi

# Pulse the board's reset line so a deep-sleeping device cold-boots and starts
# advertising again. RTS drives EN on the auto-reset circuit; DTR (GPIO0) stays
# high so it boots the application rather than the ROM downloader. Best-effort —
# a board without the auto-reset wiring just needs the shutter button instead.
_wake_device() {
    # A reader left over from an interrupted run holds the port exclusively and
    # would block both the reset pulse and this run's capture.
    if pgrep -f "esp32-s3/log.sh" >/dev/null 2>&1; then
        info "Reaping a stale serial reader still holding the port"
        pkill -f "esp32-s3/log.sh" 2>/dev/null || true
        pkill -f "python - /dev/ttyACM" 2>/dev/null || true
        sleep 1
    fi
    local port
    port="$(pio device list 2>/dev/null | grep -Eo '^/dev/(ttyACM|ttyUSB)[0-9]+' | head -n1)"
    if [[ -z "$port" ]]; then
        info "No ESP32 serial port found — skipping the reset pulse"
        return 0
    fi
    local py="python3"
    command -v pio >/dev/null 2>&1 && py="$(dirname "$(command -v pio)")/python"
    "$py" - "$port" <<'PY' 2>/dev/null || info "Could not pulse reset on the serial port"
import sys, time
import serial
with serial.Serial(sys.argv[1], 115200) as s:
    s.dtr = False   # GPIO0 high -> normal boot
    s.rts = True    # EN low  -> hold in reset
    time.sleep(0.15)
    s.rts = False   # release -> cold boot
PY
    info "Sent a reset pulse on $port; waiting for the firmware to come up"
    sleep 5
}

# Fail fast, with an actionable message, on the two preconditions that otherwise
# surface deep inside Maestro as an inscrutable `"baby" is visible failed`.
_wifi_ap_preflight() {
    # 1. Android returns ZERO BLE scan results while location services are off,
    #    even with BLUETOOTH_SCAN + ACCESS_FINE_LOCATION granted. This is a
    #    platform rule, not an app bug.
    WIFI_AP_PRIOR_LOCATION="$(adb shell settings get secure location_mode 2>/dev/null | tr -d '\r')"
    if [[ "$WIFI_AP_PRIOR_LOCATION" != "3" ]]; then
        info "Enabling location services (required for BLE scanning on Android)"
        adb shell settings put secure location_mode 3 >/dev/null 2>&1 || true
    fi

    # 2. Keep the DISPLAY awake for the whole run. Maestro drives the UI through
    #    uiautomator, which does not count as user input, so the display idle
    #    timer keeps running through every extendedWaitUntil. This journey has a
    #    long stretch with no taps at all — the High-energy tap, then the consent
    #    dialog wait, then a 60 s poll for the device IP — and a screen that dozes
    #    inside it fails in a maximally confusing way: assertions on text that IS
    #    rendered start failing (uiautomator sees nothing), and because the app is
    #    no longer foreground the in-app Wi-Fi join never runs either, so
    #    `SoftAP stations=` never appears and it reads as a networking bug.
    #    `svc power stayon true` holds the screen on while USB is attached;
    #    the teardown restores it.
    info "Holding the display awake for the run (Maestro polling does not)"
    adb shell svc power stayon true >/dev/null 2>&1 || true
    adb shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true

    # 3. The board deep-sleeps after cfg::IDLE_TIMEOUT_MS (120 s) and stops
    #    advertising, so a run started too long after the last interaction finds
    #    nothing to connect to. EXT1 (the shutter button) is the only wake source
    #    the firmware arms — but the USB-serial bridge's auto-reset circuit can
    #    pulse EN, which cold-boots the chip and brings BLE back up. That keeps
    #    the suite runnable without anyone physically at the bench.
    #
    #    MUST happen before the serial capture starts: log.sh opens the port
    #    exclusively, and a second opener gets "device reports readiness to read
    #    but returned no data".
    _wake_device
    # Advisory only. BlueZ prints a device once per discovery session and then
    # serves it from cache, so a `baby` seen by an earlier scan is simply absent
    # from this scan's output — the check reports false negatives often enough
    # that failing on it would be worse than not having it. The phone's own
    # 45 s scan inside wifi-ap-establish.yaml is the real gate.
    if command -v bluetoothctl >/dev/null 2>&1; then
        if timeout 16 bluetoothctl --timeout 12 scan on 2>/dev/null \
           | grep -qi "$WIFI_AP_SSID"; then
            success "Device is advertising as '$WIFI_AP_SSID'"
        else
            info "Host scan did not report '$WIFI_AP_SSID' (often just BlueZ cache)."
            info "Continuing — if the phone's scan also finds nothing, the board is"
            info "asleep: press the shutter button, or check the reset pulse landed."
        fi
    fi
}

_wifi_ap_teardown() {
    info "Restoring phone network state..."
    # Kill the whole PROCESS GROUP, not just the log.sh wrapper: log.sh runs the
    # serial reader as a python child, and killing only the parent orphans that
    # child still holding /dev/ttyACM0 exclusively — every later run's capture
    # then silently produces an empty file, and the reset pulse cannot open the
    # port either. `setsid` in the launcher gives us a group to signal.
    if [[ -n "$WIFI_AP_LOG_PID" ]]; then
        kill -TERM -- "-$WIFI_AP_LOG_PID" 2>/dev/null \
            || kill -TERM "$WIFI_AP_LOG_PID" 2>/dev/null || true
        sleep 1
        kill -KILL -- "-$WIFI_AP_LOG_PID" 2>/dev/null || true
    fi
    WIFI_AP_LOG_PID=""
    # Force-stop the app FIRST. This used to be the way to make the FIRMWARE drop
    # its SoftAP (BLE central gone => teardown); it no longer is — the AP now owns
    # its own lifetime and lingers for up to cfg::SOFTAP_IDLE_TIMEOUT_MS before
    # self-healing into deep sleep. It is still first for a different reason: the
    # app process holds the WifiNetworkSpecifier network, so stopping it releases
    # the local-only network and unbinds the phone before we start restoring
    # network state underneath it.
    #
    # NEARBY_WIFI_DEVICES is deliberately left granted: pm grant is idempotent, no
    # other flow asserts on its absence, and revoking it would make the next run's
    # first join fail on a permission prompt nobody is there to tap.
    adb shell am force-stop com.anonymous.ui >/dev/null 2>&1 || true
    # Forget the AP so the phone does not silently re-join it later (the SoftAP
    # accepts only ONE client — a lingering association blocks the next run).
    local net_id
    net_id="$(adb shell cmd wifi list-networks 2>/dev/null \
              | awk -v s="$WIFI_AP_SSID" '$2 == s {print $1}' | head -n1 | tr -d '\r')"
    [[ -n "$net_id" ]] && adb shell cmd wifi forget-network "$net_id" >/dev/null 2>&1 || true
    if [[ "$WIFI_AP_PRIOR_PORTAL" =~ ^[0-9]+$ ]]; then
        adb shell settings put global captive_portal_mode "$WIFI_AP_PRIOR_PORTAL" >/dev/null 2>&1 || true
    else
        adb shell settings delete global captive_portal_mode >/dev/null 2>&1 || true
    fi
    # Restore normal network selection / auto-join / scoring.
    adb shell cmd wifi reset-connected-score >/dev/null 2>&1 || true
    adb shell cmd wifi set-network-selection-config enabled enabled -a 0 >/dev/null 2>&1 || true
    adb shell cmd wifi stop-restricting-auto-join-to-subscription-id >/dev/null 2>&1 || true
    adb shell svc data enable >/dev/null 2>&1 || true
    # wifi_on is 1/0; anything else (null) means "leave it alone".
    if [[ "$WIFI_AP_PRIOR_WIFI" == "0" ]]; then
        adb shell svc wifi disable >/dev/null 2>&1 || true
    fi
    if [[ "$WIFI_AP_PRIOR_LOCATION" =~ ^[0-9]+$ && "$WIFI_AP_PRIOR_LOCATION" != "3" ]]; then
        adb shell settings put secure location_mode "$WIFI_AP_PRIOR_LOCATION" >/dev/null 2>&1 || true
    fi
    # Let the display sleep normally again (see the preflight).
    adb shell svc power stayon false >/dev/null 2>&1 || true
}

e2e_android_wifi_ap() {
    local code=0
    _e2e_android_wifi_ap_run "$@" || code=$?
    _wifi_ap_teardown
    return $code
}

_e2e_android_wifi_ap_run() {
    local flows_dir="$1"
    local esp_dir="$SCRIPT_DIR/esp32-s3"
    local ap_ssid="$WIFI_AP_SSID"
    local ap_pass="babypassword"

    # Snapshot what we are about to change.
    WIFI_AP_PRIOR_WIFI="$(adb shell settings get global wifi_on 2>/dev/null | tr -d '\r')"
    WIFI_AP_PRIOR_PORTAL="$(adb shell settings get global captive_portal_mode 2>/dev/null | tr -d '\r')"
    WIFI_AP_SERIAL_LOG="$(mktemp -t baby-e2e-serial-XXXXXX.log)"
    local serial_log="$WIFI_AP_SERIAL_LOG"
    info "Phone state before: wifi_on=$WIFI_AP_PRIOR_WIFI captive_portal_mode=$WIFI_AP_PRIOR_PORTAL"

    _wifi_ap_preflight || return 1

    # The release APK must permit cleartext to 192.168.4.1 or every request the
    # app makes to the device fails with "Cleartext HTTP traffic not permitted".
    # That is supplied by ui/plugins/with-local-http.js at prebuild time, so an
    # APK built before that plugin existed will fail flow 2 in a way that looks
    # like a network problem. Surface it up front.
    info "Reminder: the installed APK must be built with ui/plugins/with-local-http"
    info "  (npx expo prebuild --platform android && ./build.sh ui --deploy)"
    info "  --deploy is required: plain './build.sh ui' builds but does NOT install."

    # Wi-Fi comes up HERE, well before the join, in BOTH modes. Deferring it
    # until the join was tried and is measurably worse: the radio needs time to
    # initialise and populate scan results. `connect-network` against a
    # just-enabled radio returns success while the association silently never
    # completes, and a WifiNetworkSpecifier request cannot enable the radio at all
    # (Android 10+ forbids apps from turning Wi-Fi on, which is why the app
    # reports 'wifi-off' rather than fixing it).
    #
    # captive_portal_mode 0 in both modes. A specifier request removes
    # NET_CAPABILITY_INTERNET so nothing validates the AP, but the "no internet"
    # notification can still steal focus — which breaks Maestro taps and, worse,
    # BACKGROUNDS the app. Backgrounding is a documented teardown trigger for a
    # local-only network, so in `app` mode that notification does not just annoy,
    # it severs the route.
    if [[ "$WIFI_AP_JOIN" == "adb" ]]; then
        # The SoftAP has no internet. Android's connectivity probe marks it "bad"
        # and can shunt app traffic back to cellular, stranding 192.168.4.1.
        # Turning mobile data off makes the AP the only route.
        info "Preparing phone (adb join): mobile data off, captive-portal probe off, Wi-Fi on"
        adb shell svc data disable >/dev/null 2>&1 || true
    else
        # Mobile data stays ON deliberately. bindProcessToNetwork is exactly the
        # mechanism that keeps app traffic on an internet-less AP while a working
        # default route exists — so leaving cellular up is what makes this run
        # PROVE the binding works instead of assuming it.
        info "Preparing phone (in-app join): captive-portal probe off, Wi-Fi on, mobile data left ON"
        # NEARBY_WIFI_DEVICES is required (API 33+) for requestNetwork with a
        # WifiNetworkSpecifier; without it the join fails and the app falls back
        # to the manual instructions. Granted only in THIS runner —
        # bluetooth-permission.yaml deliberately exercises the ungranted state.
        #
        # Verified, not assumed: an ungranted permission silently downgrades the
        # journey to the manual path, which is not the code path this mode
        # exists to exercise — that MUST fail loudly, not pass quietly.
        adb shell pm grant com.anonymous.ui android.permission.NEARBY_WIFI_DEVICES \
            >/dev/null 2>&1 || true
        if ! adb shell dumpsys package com.anonymous.ui 2>/dev/null \
             | grep 'android.permission.NEARBY_WIFI_DEVICES' \
             | grep -q 'granted=true'; then
            error "NEARBY_WIFI_DEVICES is not granted to com.anonymous.ui — the in-app"
            error "  join would silently fall back to the manual instructions."
            error "  Reinstall the APK (./build.sh ui --deploy) or grant it by hand."
            return 1
        fi
    fi
    adb shell settings put global captive_portal_mode 0 >/dev/null 2>&1 || true
    adb shell svc wifi enable >/dev/null 2>&1 || true
    # Defensive: a run killed mid-flight leaves `-a 2` ("do not re-evaluate
    # network selection") set, which stops Android leaving whatever saved network
    # it is on. Harmless in `app` mode (a local-only network is never the primary
    # association) but reset in both so a stuck state never carries over.
    adb shell cmd wifi set-network-selection-config enabled enabled -a 0 >/dev/null 2>&1 || true

    # Capture the device's own audit trail for the whole run. Maestro sees only
    # the UI, so the BLE token order and the SoftAP bring-up are asserted here
    # instead (esp32-s3/AGENTS.md §7 "serial log assertions").
    #
    # In app-join mode the serial log is MANDATORY: adb has no route to
    # 192.168.4.1 (it is not the process bound to the local-only network), so
    # `SoftAP stations=1` in this log is the only evidence the join happened at
    # all. Skipping capture there turns "the phone never associated" into a
    # green run. ALLOW_NO_SERIAL=1 is the explicit, logged waiver.
    if [[ -x "$esp_dir/log.sh" ]] && command -v jq >/dev/null 2>&1; then
        # setsid so the reader gets its own process group — see the teardown.
        setsid "$esp_dir/log.sh" >"$serial_log" 2>/dev/null &
        WIFI_AP_LOG_PID=$!
        info "Capturing ESP32 serial to $serial_log"
    elif [[ "$WIFI_AP_JOIN" != "adb" && "${ALLOW_NO_SERIAL:-0}" != "1" ]]; then
        error "Serial capture unavailable (needs an executable esp32-s3/log.sh + jq),"
        error "  and app-join mode has no other witness that the phone associated."
        error "  Fix the capture, or run with ALLOW_NO_SERIAL=1 to waive it, or use"
        error "  WIFI_AP_JOIN=adb (which probes HTTP from the phone instead)."
        return 1
    else
        info "Skipping serial capture (needs esp32-s3/log.sh + jq)"
    fi

    if [[ "$WIFI_AP_JOIN" != "adb" ]]; then
        # One flow, three parts (establish -> consent dialog -> photo). There is
        # no external join to sequence around any more, and a single Maestro
        # invocation removes the seam where a relaunch could release the app's
        # local-only network.
        #
        # No _probe_device_http: `adb shell` is not the process that called
        # requestNetwork, so it has no route to 192.168.4.1 at all — the
        # device-side witness is the `SoftAP stations=` serial line instead.
        # No HEALTH_SETTLE_S either: the join and the health probe both happen
        # inside the flow, covered by its own extendedWaitUntil budgets.
        info "Running the SoftAP journey (in-app join; Maestro taps the consent dialog)"
        local jcode=0
        maestro test "$flows_dir/wifi-ap-journey.yaml" || jcode=$?
        # Give the last lines time to drain before the trap kills the reader.
        sleep 2
        # Deliberately asserted even when the flow FAILED: without a reachable
        # HTTP probe in this mode, the serial timeline is the only thing that says
        # which leg broke (AP never came up / phone never associated / capture
        # never happened / the AP got torn down under us). 'required': an empty
        # log in this mode is itself a failure — see _assert_serial.
        if [[ "${ALLOW_NO_SERIAL:-0}" == "1" ]]; then
            _assert_serial "$serial_log" || jcode=1
        else
            _assert_serial "$serial_log" required || jcode=1
        fi
        # Stability BEFORE fallback: the fallback phase deliberately lets the
        # AP die, after which there is nothing left to re-join.
        if [[ "${WIFI_AP_STABILITY:-0}" == "1" && $jcode -eq 0 ]]; then
            _wifi_ap_stability_phase "$flows_dir" "$serial_log" || jcode=1
        fi
        # The way back to Bluetooth. Two mutually exclusive endings, both of
        # which must leave the app on BLE: the explicit switch (default — the
        # user taps Bluetooth and the app POSTs /bluetooth over the AP), or the
        # opt-in idle fallback (the AP dies on its own and the app follows).
        if [[ $jcode -eq 0 ]]; then
            if [[ "${WIFI_AP_FALLBACK:-0}" == "1" ]]; then
                _fallback_to_ble_phase "$flows_dir" "$serial_log" || jcode=1
            elif [[ "${WIFI_AP_RETURN:-1}" == "1" ]]; then
                _return_to_ble_phase "$flows_dir" "$serial_log" || jcode=1
            fi
        fi
        return $jcode
    fi

    info "Flow 1/2: establishing the SoftAP and reading back the device IP"
    maestro test "$flows_dir/wifi-ap-establish.yaml" || return $?

    info "Joining the phone to '$ap_ssid'..."
    # Make sure network selection is UNCONSTRAINED while we are trying to move
    # the phone off whatever saved network it is on. The `-a 2` override below
    # (applied only AFTER association) means "do not re-evaluate selection once
    # associated" — extremely useful for holding onto the internet-less SoftAP,
    # and actively harmful before the switch, because it also stops Android
    # leaving the saved network. A run killed mid-flight leaves it set, which
    # is why this resets it rather than assuming a clean slate.
    adb shell cmd wifi set-network-selection-config enabled enabled -a 0 >/dev/null 2>&1 || true
    # Force a fresh scan: the SoftAP started only seconds ago, after the radio
    # was already up, so it may not be in the cached results connect-network
    # picks from.
    adb shell cmd wifi start-scan >/dev/null 2>&1 || true
    sleep 3

    # Gate on an actual address in the SoftAP's subnet, not on parsing the text
    # of `cmd wifi status` — association is reported before DHCP completes, and
    # the phrasing is not stable across Android versions.
    #
    # Re-issue connect-network periodically rather than once: the first attempt
    # can land before the AP is scannable, and it fails silently when it does.
    # Association and DHCP are separate waits. Android reports "connected to
    # <ssid>" as soon as the 4-way handshake finishes, but then takes its time
    # over DHCP on a network it has not validated — collapsing both into one
    # budget made a slow lease look like a failed join.
    local waited=0
    local associated=0
    while [[ $waited -lt 60 ]]; do
        if adb shell cmd wifi status 2>/dev/null | grep -q "connected to \"$ap_ssid\""; then
            associated=1
            break
        fi
        if (( waited % 6 == 0 )); then
            local out
            out="$(adb shell cmd wifi connect-network "$ap_ssid" wpa2 "$ap_pass" 2>&1 | tr -d '\r')"
            [[ -n "$out" ]] && info "connect-network: $out"
        fi
        sleep 3
        waited=$((waited + 3))
    done

    if [[ $associated -ne 1 ]]; then
        error "Phone did not associate with '$ap_ssid' within ${waited}s"
        adb shell cmd wifi status 2>/dev/null | grep -o 'connected to "[^"]*"' | head -1 >&2 || true
        error "Common causes:"
        # A dropped BLE central no longer costs the AP — the firmware keeps it and
        # times it out on its own (cfg::SOFTAP_IDLE_TIMEOUT_MS). What remains is
        # the AP expiring because nothing talked HTTP to it for two minutes.
        error "  - the AP idle-timed out (no HTTP for ~160 s) or the device"
        error "    deep-slept — check the serial log for 'SoftAP idle timeout'"
        error "  - something else is already joined (SOFTAP_MAX_CLIENTS is 1);"
        error "    a previous run's phone can still be associated for up to 2 min"
        return 1
    fi
    info "Associated with '$ap_ssid' after ${waited}s; waiting for DHCP"
    # NOW pin the association: a high connected score plus "do not re-evaluate
    # network selection" keeps Android from deciding the internet-less AP is
    # unusable and roaming back to a saved network mid-run.
    adb shell cmd wifi set-connected-score 60 >/dev/null 2>&1 || true
    adb shell cmd wifi set-network-selection-config enabled enabled -a 2 >/dev/null 2>&1 || true

    local dhcp=0
    local dwaited=0
    while [[ $dwaited -lt 45 ]]; do
        if adb shell ip -f inet addr show wlan0 2>/dev/null | grep -q 'inet 192\.168\.4\.'; then
            dhcp=1
            break
        fi
        sleep 3
        dwaited=$((dwaited + 3))
    done
    if [[ $dhcp -ne 1 ]]; then
        error "Associated with '$ap_ssid' but no DHCP lease on the 192.168.4.0/24 subnet after ${dwaited}s"
        adb shell ip -f inet addr show wlan0 2>/dev/null | grep inet >&2 || true
        return 1
    fi
    waited=$((waited + dwaited))
    success "Phone joined '$ap_ssid' after ${waited}s ($(adb shell ip -f inet addr show wlan0 2>/dev/null | grep -o 'inet 192\.168\.4\.[0-9]*' | head -1))"

    _probe_device_http "$ap_ssid" || return 1

    # The app's own health probe retries for ~55 s (SOFTAP_HEALTH_TIMEOUTS_MS)
    # from the moment WIFI_READY landed, so by now it has had a reachable host
    # for at least one attempt. Give the in-flight attempt time to resolve
    # before the next flow asserts on the resulting state.
    info "Waiting ${HEALTH_SETTLE_S:-15}s for the app's SoftAP health probe to land"
    sleep "${HEALTH_SETTLE_S:-15}"

    info "Flow 2/2: capturing a photo and previewing it over the AP"
    maestro test "$flows_dir/wifi-ap-photo.yaml" || return $?

    # Give the last lines time to drain before the trap kills the reader.
    sleep 2
    _assert_serial "$serial_log"
}

# Assert the device's HTTP surface FROM THE PHONE. The host deliberately never
# joins the SoftAP (cfg::SOFTAP_MAX_CLIENTS is 1 — it would lock the phone out),
# so the probe has to run on the device that is actually on the AP.
#
# The Pixel ships neither curl nor wget; toybox `nc` is the available client.
_probe_device_http() {
    local ap_ssid="$1"
    local ip="192.168.4.1"

    # Advisory only — the firmware's lwIP stack is not guaranteed to answer
    # ICMP, so a failed ping does not mean HTTP is unreachable. The real gate is
    # the request below.
    if adb shell ping -c2 -W2 "$ip" >/dev/null 2>&1; then
        info "ICMP reachable: $ip"
    else
        info "No ICMP reply from $ip (not necessarily a problem)"
    fi

    # -w 8, not 5: GET /status takes the cross-core SD lock to compute
    # storage_free, so it can sit behind a Core-1 capture or a logger flush.
    local get
    get() {
        adb shell "printf 'GET $1 HTTP/1.0\r\nHost: $ip\r\nConnection: close\r\n\r\n' \
                   | nc -w 8 $ip 80" 2>/dev/null | tr -d '\r'
    }

    # Retry: the route is usable a moment after DHCP, and the device may still
    # be finishing its HTTP server bring-up.
    local health="" attempt
    for attempt in 1 2 3 4 5 6; do
        health="$(get /health)"
        grep -q '"status":"ok"' <<<"$health" && break
        sleep 4
    done
    if ! grep -q '"status":"ok"' <<<"$health"; then
        error "GET http://$ip/health did not return {\"status\":\"ok\"} after 6 tries."
        error "Last response (empty = connection refused/timed out):"
        printf '%s\n' "$health" >&2
        error "Phone network state:"
        adb shell ip -f inet addr show wlan0 2>/dev/null | grep inet >&2 || true
        adb shell ip route 2>/dev/null | head -4 >&2 || true
        return 1
    fi
    success "GET http://$ip/health → status=ok"

    local status=""
    for attempt in 1 2 3 4; do
        status="$(get /status)"
        grep -q '"current_transport"' <<<"$status" && break
        sleep 3
    done
    if ! grep -q '"current_transport":"wifi_ap"' <<<"$status"; then
        error "GET http://$ip/status current_transport is not wifi_ap after 4 tries."
        error "Last response (empty = timed out; /status blocks on the SD lock to"
        error "compute storage_free, so a busy card can starve it):"
        printf '%s\n' "$status" >&2
        return 1
    fi
    # Failures, not notes: a wrong mode or IP here means the device is not in
    # the state the rest of the journey assumes, and letting the run continue
    # just moves the failure somewhere less legible.
    if ! grep -q '"mode":"AP"' <<<"$status"; then
        error "GET http://$ip/status mode is not \"AP\":"
        printf '%s\n' "$status" >&2
        return 1
    fi
    if ! grep -q "\"ip\":\"$ip\"" <<<"$status"; then
        error "GET http://$ip/status ip does not echo $ip:"
        printf '%s\n' "$status" >&2
        return 1
    fi
    success "GET http://$ip/status → current_transport=wifi_ap"
}

# Opt-in stability phase (WIFI_AP_STABILITY=1, app-join mode only): prove the
# drop→re-join loop on real hardware. Backgrounding the app makes Android
# release the specifier network (the documented teardown), the firmware sees
# the station leave, and re-foregrounding must re-join WITHOUT a consent
# dialog (the AP was already approved) and capture again over the re-joined
# binding. This pins:
#   - app: attemptRejoin re-arming + the reset-on-verified-health budget
#   - firmware: split station events (`SoftAP station left aid=…`) and the
#     freed single client slot (SOFTAP_MAX_CLIENTS=1 + inactivity timer)
#   - the AP SURVIVING the flap (no low-energy fallback in the serial log)
_wifi_ap_stability_phase() {
    local flows_dir="$1"
    local log_file="$2"
    if [[ ! -s "$log_file" ]]; then
        error "Stability phase needs the serial log (its witnesses live there)"
        return 1
    fi

    info "Stability phase: backgrounding the app to drop the specifier network"
    adb shell input keyevent KEYCODE_HOME

    # The station-left witness (split station events). Generous deadline: the
    # OS can take a moment to release the network after HOME.
    local left_line='SoftAP station left aid='
    local deadline=$((SECONDS + 90))
    while (( SECONDS < deadline )); do
        grep -qE "$left_line" "$log_file" && break
        sleep 3
    done
    if ! grep -qE "$left_line" "$log_file"; then
        error "serial: MISSING 'SoftAP station left aid=…' within 90 s of HOME —"
        error "  Android never released the specifier network, or the split"
        error "  station events regressed (single-flag WifiManager handler)"
        return 1
    fi
    success "serial: station left after backgrounding"

    # Foreground WITHOUT restarting (monkey does not force-stop; launchApp
    # would kill the process that owns the re-join this phase proves).
    info "Re-foregrounding the app; expecting an automatic re-join"
    adb shell monkey -p com.anonymous.ui -c android.intent.category.LAUNCHER 1 \
        >/dev/null 2>&1 || true

    local scode=0
    maestro test "$flows_dir/wifi-ap-reconnect.yaml" || scode=$?
    sleep 2
    _assert_serial_stability "$log_file" || scode=1
    return $scode
}

# Serial witnesses for the stability phase, on top of _assert_serial's.
_assert_serial_stability() {
    local log_file="$1"
    local failed=0

    # Two distinct associations: the journey's join and the re-join.
    local stations_one
    stations_one="$(grep -cE 'SoftAP stations=1' "$log_file" || true)"
    if [[ "$stations_one" -ge 2 ]]; then
        success "serial: SoftAP stations=1 seen ${stations_one}x (join + re-join)"
    else
        error "serial: expected 'SoftAP stations=1' at least twice (join + re-join), saw ${stations_one}"
        failed=1
    fi

    if grep -qE 'SoftAP station left aid=' "$log_file"; then
        success "serial: SoftAP station left aid=…"
    else
        error "serial: MISSING 'SoftAP station left aid=…'"
        failed=1
    fi

    # The AP must have SURVIVED the flap — a low-energy fallback here means it
    # died while the phone was merely backgrounded for a few seconds.
    if grep -qE 'SoftAP down: BLE advertising restored' "$log_file"; then
        error "serial: REGRESSION — the AP fell back to BLE during the flap;"
        error "  either the idle deadline no longer defers correctly or the"
        error "  disconnect handling tore the AP down"
        failed=1
    else
        success "serial: absent (as intended): SoftAP down: BLE advertising restored"
    fi

    [[ $failed -eq 0 ]] || return 1
}

# Opt-in energy-fallback phase (WIFI_AP_FALLBACK=1, app-join mode only): prove
# on real hardware that the device leaves AP mode ON ITS OWN and lands back on
# BLE advertising, per cfg::SOFTAP_IDLE_TIMEOUT_MS (160 s).
#
# Backgrounding the app is the trigger: it stops the app's /status polling AND
# makes Android release the specifier network (a documented teardown for
# local-only networks), so the device sees the station leave and HTTP goes
# quiet. The app's background re-join churn can keep the phone re-associating
# for a few minutes first (bounded by SOFTAP_REJOIN_MAX), which is why the
# deadline is generous — and why this phase is opt-in rather than part of every
# run.
#
# The phone-side half of the fallback (the app noticing the AP is gone and
# nudging BLE back up) has no pinned serial witness yet: verify it interactively
# after this phase by checking the app reconnects once the device re-advertises.
_fallback_to_ble_phase() {
    local flows_dir="$1"
    local log_file="$2"
    if [[ ! -s "$log_file" ]]; then
        info "No serial captured — cannot run the fallback phase"
        return 0
    fi
    info "Fallback phase: backgrounding the app; waiting for the AP idle timeout (~160 s + re-join churn)"
    adb shell input keyevent KEYCODE_HOME
    # Exact greppable key from shutdownSoftApSurface() (exclusive-energy-modes
    # F4): the AP surface is down AND advertising is back — the device is in
    # Low energy again.
    local fallback_line='SoftAP down: BLE advertising restored \(low energy fallback\)'
    local deadline=$((SECONDS + 600))
    while (( SECONDS < deadline )); do
        grep -qE "$fallback_line" "$log_file" && break
        sleep 10
    done
    if ! grep -qE "$fallback_line" "$log_file"; then
        error "serial: MISSING 'SoftAP down: BLE advertising restored (low energy fallback)'"
        error "  within 600 s of backgrounding — the AP never fell back to BLE. Check the"
        error "  serial log for what kept it alive (stations re-associating, HTTP"
        error "  activity) or what it did instead (an immediate deep sleep would mean the"
        error "  unconditional lastActivityMs reset in shutdownSoftApSurface regressed)"
        return 1
    fi
    success "serial: SoftAP fell back to BLE advertising (low energy fallback)"
    if grep -qE 'SoftAP teardown armed \(SoftAP idle timeout\)' "$log_file"; then
        success "serial: fallback reason was the idle timeout"
    else
        info "note: fallback fired for a different reason — check the 'SoftAP teardown armed (…)' line"
    fi
    # Foreground WITHOUT restarting (monkey does not force-stop; launchApp
    # would): the app's own fallback path should now notice the AP is gone,
    # flip the device off wifi_ap, and nudge the BLE session back up.
    adb shell monkey -p com.anonymous.ui -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true
    info "App foregrounded — expecting the device card back on Bluetooth"
    local fcode=0
    maestro test "$flows_dir/wifi-ap-ble-restored.yaml" || fcode=$?
    if (( fcode == 0 )); then
        success "app: back on Bluetooth after the low energy fallback"
    fi
    return $fcode
}

# Default closing phase (app-join mode; WIFI_AP_RETURN=0 skips it): the USER
# switches back to Bluetooth from the picker. The app asks for it over the AP
# it is still bound to — `POST /bluetooth`, bodiless, the HTTP twin of the BLE
# `SWITCH:ble` opcode — and the firmware advertises BLE BESIDE the kept AP
# (coexistence window), confirms TRANSPORT:ble on the app's subscribe, and only
# then tears the AP down. Maestro proves the app side (glyph back on Bluetooth,
# no failure copy); the serial log proves the device walked exactly that path
# rather than idling out.
_return_to_ble_phase() {
    local flows_dir="$1"
    local log_file="$2"
    info "Return phase: switching back to Bluetooth from the Connection mode picker"
    local rcode=0
    maestro test "$flows_dir/wifi-ap-to-ble.yaml" || rcode=$?
    sleep 2
    if [[ ! -s "$log_file" ]]; then
        info "No serial captured — skipping the return-phase device-side assertions"
        return $rcode
    fi
    local missing=0 pattern
    for pattern in \
        'switch ble START — BLE advertising beside wifi_ap, Wi-Fi kept up' \
        'transport wifi_ap -> ble' \
        'switch ble SUCCESS — Wi-Fi torn down after LINK_READY'
    do
        if grep -qE "$pattern" "$log_file"; then
            success "serial: found '$pattern'"
        else
            error "serial: MISSING '$pattern'"
            missing=1
        fi
    done
    if (( missing )); then
        error "  The app reported Bluetooth but the device never logged the explicit"
        error "  switch: either the POST never reached 192.168.4.1 (binding released"
        error "  too early — see useSoftApJoin's teardown ordering), the app never"
        error "  subscribed on the new BLE link inside the 30 s window ('switch ble"
        error "  timeout'), or the AP went down for another reason (check"
        error "  'SoftAP teardown armed (…)')."
        rcode=1
    fi
    return $rcode
}

# Grep the captured serial for the firmware lines that prove the device side of
# the journey. Second arg 'required' makes an EMPTY log a failure: in app-join
# mode this log is the only join witness, so an empty one means the run proved
# nothing. Without it (adb mode), the HTTP probe already vouched for the device
# and a skipped capture stays advisory.
_assert_serial() {
    local log_file="$1"
    local required="${2:-}"
    if [[ ! -s "$log_file" ]]; then
        if [[ "$required" == "required" ]]; then
            error "Serial log is empty but required — no device-side evidence of the"
            error "  journey exists. Check the reader (esp32-s3/log.sh), the port, and"
            error "  that no stale reader held /dev/ttyACM0 exclusively."
            return 1
        fi
        info "No serial captured — skipping device-side log assertions"
        return 0
    fi
    local missing=0 pattern
    for pattern in \
        'SoftAP started: 192.168.4.1' \
        'HTTP server started on port 80' \
        'transport .* -> wifi_ap' \
        'SoftAP stations=1' \
        'wifi active: BLE torn down \(exclusive\)' \
        '\[SAVED\] /photos/photo_'
    do
        if grep -qE "$pattern" "$log_file"; then
            success "serial: $pattern"
        else
            error "serial: MISSING '$pattern'"
            missing=1
        fi
    done

    # Exclusivity ordering: the HTTP surface must never open while GATT is
    # still up, so the teardown line has to precede the server-start line
    # (finalizeWifiBringUp tears BLE down BEFORE httpServer::start()). Both
    # patterns are already required above, so absence is reported there —
    # this only checks the order of the first occurrences.
    local ble_ln http_ln
    ble_ln=$(grep -nE 'wifi active: BLE torn down \(exclusive\)' "$log_file" | head -1 | cut -d: -f1)
    http_ln=$(grep -nE 'HTTP server started on port 80' "$log_file" | head -1 | cut -d: -f1)
    if [[ -n "$ble_ln" && -n "$http_ln" ]]; then
        if (( ble_ln < http_ln )); then
            success "serial: BLE teardown precedes HTTP start (exclusive hand-off ordering)"
        else
            error "serial: HTTP started BEFORE BLE teardown — exclusivity ordering violated"
            missing=1
        fi
    fi

    # Name the failure instead of letting it surface two flows later as a vague
    # preview assertion: an AP that came up but never saw a station means the
    # join itself never happened on the phone side.
    if grep -qE 'SoftAP started: 192.168.4.1' "$log_file" \
       && ! grep -qE 'SoftAP stations=1' "$log_file"; then
        error "diagnosis: the AP came up but NO station ever associated — either the"
        error "  platform consent dialog was never matched (run 'maestro hierarchy'"
        error "  while it is showing and compare with wifi-ap-dialog.yaml), or the"
        error "  in-app join fell back to the manual instructions (permission,"
        error "  Wi-Fi off, or the specifier request timed out)."
    fi

    # `SoftAP stations=1` is the device's own proof that the phone associated. It
    # matters most in `app` mode, where the host cannot probe 192.168.4.1 at all
    # (adb shell is not the process bound to the local-only network), so this line
    # is the ONLY evidence the join actually happened rather than the app quietly
    # falling back to the manual instructions.
    #
    # `wifi active: BLE torn down (exclusive)` is the exclusivity invariant
    # (exclusive-energy-modes): EVERY successful Wi-Fi bring-up deinits NimBLE
    # in finalizeWifiBringUp — no station-associated/HTTP-served heuristic any
    # more. Its presence proves the run exercised the High-energy (HTTP-only)
    # pipeline: with BLE gone, the journey's capture can ONLY have been
    # POST /capture.

    # Negative assertions — revert detectors. Each names a behaviour that was
    # deliberately removed and whose return would break the journey in a way the
    # UI assertions describe only vaguely.
    #
    # Honest caveat: 'BLE central gone — disconnecting Wi-Fi' still EXISTS in the
    # firmware, but under exclusivity it is defensive-only (a live central cannot
    # coexist with active Wi-Fi; it can fire only in the establishing window), so
    # its absence here is a real signal about this AP run. 'SCAN_WIFI forcing
    # AP->STA' no longer exists in the tree at all, and 'SoftAP active: BLE torn
    # down' was the deleted heuristic handoff's line (station associated + HTTP
    # served ⇒ tear BLE) — both can only fire on a revert; cheap insurance, not
    # an active check.
    for pattern in \
        'BLE central gone — disconnecting Wi-Fi' \
        'SCAN_WIFI forcing AP->STA' \
        'SoftAP active: BLE torn down'
    do
        if grep -qE "$pattern" "$log_file"; then
            error "serial: REGRESSION — '$pattern' should no longer happen"
            error "  the SoftAP owns its lifetime via cfg::SOFTAP_IDLE_TIMEOUT_MS, and"
            error "  BLE teardown is unconditional at bring-up (exclusive energy modes),"
            error "  never a station-associated/HTTP-served heuristic"
            missing=1
        else
            success "serial: absent (as intended): $pattern"
        fi
    done

    [[ $missing -eq 0 ]] || return 1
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
            echo "Usage: $0 e2e {web|android|esp32} [test-filter|wifi-ap|simulate|real|both]"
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
        echo "  e2e android wifi-ap              - Wi-Fi SoftAP + photo journey (needs ESP32 + phone)"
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
        echo "  WIFI_AP_JOIN=app    - (default) the app joins the SoftAP itself via"
        echo "                        WifiNetworkSpecifier; Maestro taps the platform"
        echo "                        consent dialog. Exercises the real user path."
        echo "  WIFI_AP_JOIN=adb    - tests.sh joins the AP with 'cmd wifi"
        echo "                        connect-network' instead. Keeps the firmware side"
        echo "                        testable without the consent dialog."
        echo "  HEALTH_SETTLE_S=15  - adb-join mode only: wait for the app's health"
        echo "                        probe to land before the photo flow."
        echo "  WIFI_AP_STABILITY=1 - app-join mode only: after a green journey,"
        echo "                        background the app (drops the specifier net),"
        echo "                        re-foreground, and prove the automatic re-join"
        echo "                        with a second capture (wifi-ap-reconnect.yaml)."
        echo "  WIFI_AP_RETURN=0    - app-join mode only: skip the default closing leg"
        echo "                        that switches back to Bluetooth from the picker"
        echo "                        (POST /bluetooth over the AP, wifi-ap-to-ble.yaml)."
        echo "  WIFI_AP_FALLBACK=1  - app-join mode only: instead of the return leg,"
        echo "                        let the AP idle out and prove the app lands back"
        echo "                        on Bluetooth by itself (wifi-ap-ble-restored.yaml)."
        echo "  ANDROID_SERIAL=...  - pick the ADB device when several are attached"
        echo "                        (required then; exported automatically when one)."
        echo "  ALLOW_NO_SERIAL=1   - waive the mandatory ESP32 serial capture in"
        echo "                        app-join mode (the run loses its only join witness)."
        exit 1
        ;;
esac
