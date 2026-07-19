---
spec: esp32
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict

**Feasible on the ESP32-S3.** The contract in `feature.md` §2 expresses a
behavioural convention over the existing `contracts/ble/gatt-profile.yaml`
GATT surface (no new service/characteristic, `/contracts` unchanged). All UUIDs,
`device_name: baby`, and the `read` / `write` / `notify` properties named for
the "Device Information" and "Baby Control" services match
`contracts/ble/gatt-profile.yaml` exactly and validate against
`contracts/ble/gatt-schema.json` (allowed property enum
`["read","write","write-without-response","notify","indicate"]`, format enum
includes `string`). The three payload tokens `LINK_READY`, `PING`, `PONG` are
short ASCII strings well within the BLE ATT MTU and the contract's `string`
format — no schema violation.

Key device-side risks planned around in §4 (none blocking):

- **BLE stack memory.** The NimBLE / ESP-IDF BLE stack reserves a large heap
  chunk at `BLEDevice::init` time. With only the contracted two services and
  three tiny string characteristics this is well inside the 512 KB per-feature
  budget, but it must be measured against the existing camera/heap work in
  `esp32-s3/examples/Esp32-CamWebsocket`. No coexistence with `esp_camera`
  is required by *this* feature — the photo path lives on the
  `ble-wifi-connectivity` branch — so heap pressure is lower here.
- **Advertising lifecycle.** `feature.md` §2 requires continuous advertising
  on boot and resume-on-disconnect. `Server.ino` shows the pattern
  (`pServer->advertiseOnDisconnect(true); BLEDevice::startAdvertising();`)
  that this feature will reuse, with the advertised name set to `baby` (not the
  example's hard-coded string). The current `BleConnectivity.cpp` does not yet
  call `advertiseOnDisconnect(true)` — §4 adds it.
- **GATT server callbacks.** The Command (write) characteristic needs an
  `onWrite` callback (pattern from `Write.ino` `BLECharacteristicCallbacks`)
  that emits `PONG` on the Status (notify) characteristic; the Status
  characteristic must be created with `PROPERTY_NOTIFY` and a CCCD
  (`BLE2902`) — the `Notify.ino` example demonstrates this. The `LINK_READY`
  notify is gated on the **first Status CCCD-enable** of a connection, detected
  via a `BLECharacteristicCallbacks::onStatus` override on the Status char
  (not on the bare `BLEServerCallbacks::onConnect` event, which fires before
  the central has subscribed and would be silently dropped by the stack).
- **PING/PONG/LINK_READY semantics.** The contract pins the exact strings;
  the firmware echoes `PING`→`PONG` via byte-exact `std::string` comparison
  and emits `LINK_READY` exactly once per connection, reset on disconnect.
  Unknown command strings are ignored, not echoed (defensive handling, §4).

Feasibility is defended by the existence of the four example skeletons cited
in the **Examples** section: a complete GATT server, a notify characteristic,
a write callback, and (for context only) a scanner. No new Arduino/ESP-IDF
dependency is required beyond the already-present `BLE` library.

> **Separation-of-concerns note.** `feature.md` §2 is correctly high-level —
> it does not specify GPIO pins, BLE stack APIs, MTU sizes, callback class
> names, or memory attributes. All of those belong in this spec's §4 and are
> drafted below. No objections remain.

## 2. Active Objections

> One block per objection, format below. While any are open: set
> `status: objection_raised` in the frontmatter and keep `objection_count`
> equal to the number of open blocks here.

No objections — round 1 resolved. All four round-1 objections were addressed
by `feature.md` §2 (steps 2–4 of "Connection-Readiness Behaviour" + the
"Matching Semantics" subsection) and have been moved to §3 with
`Status: resolved`.

<!-- template — copy per objection:
- Field: `telemetry.frequency`
  Issue: 1000 Hz exceeds safe sampling + RAM budget (≤512 KB per feature).
  Proposal: cap at 100 Hz.
  Location: feature.md §2 Shared Contract
  Status: open
-->

## 3. Resolved Objections

<!-- move a block here (Status: resolved) once feature.md addresses it -->

- Field: `feature.md §2 Connection-Readiness Behaviour step 2 / §2 Payload Dictionary "LINK_READY"`
  Issue: `feature.md` said the device emits `LINK_READY` "when a central
  connects and the GATT server is initialized", but a BLE notify can only be
  delivered after the central has enabled the Status CCCD; an emit-on-
  `onConnect` is silently dropped.
  Proposal: Pin the `LINK_READY` trigger to **CCCD-enable** (the
  `BLE2902` onSubscribe / notifications-enabled callback), not raw `onConnect`.
  Location: `feature.md §2.Connection-Readiness Behaviour` + `§2.Payload Dictionary "LINK_READY"`
  Resolution: Addressed by `feature.md §2` step 2 "`LINK_READY` trigger
  (CCCD-gated)" — emit only after the central enables the Status CCCD, never
  on the bare `onConnect` link-up event.
  Status: resolved

- Field: `feature.md §2 Payload Dictionary "LINK_READY" ("once per connection") + §2 step 6 (resume advertising on disconnect)`
  Issue: "Emitted once on connect" was ambiguous between "exactly once per
  session" and "once ever across reboots"; the per-connection flag semantics
  were unspecified.
  Proposal: Clarify that `LINK_READY` is emitted **exactly once per
  established BLE connection**, re-emitted on each reconnect, suppressed on a
  same-connection CCCD re-subscribe.
  Location: `feature.md §2.Payload Dictionary` + `§2.Connection-Readiness Behaviour`
  Resolution: Addressed by `feature.md §2` step 3 "`LINK_READY` lifecycle" —
  exactly once per connection, reset on disconnect, fresh emit on reconnect's
  first CCCD-enable, not re-emitted on same-connection re-subscribe.
  Status: resolved

- Field: `feature.md §2 Connection-Readiness Behaviour (edge case: disconnect before LINK_READY delivered)`
  Issue: `feature.md` was silent on what the device must do if the central
  disconnects between CCCD-enable and `LINK_READY` delivery.
  Proposal: Discard any pending `LINK_READY`; emit a fresh one on the next
  connection's CCCD-enable (no late delivery, no cross-connection buffering).
  Location: `feature.md §2.Connection-Readiness Behaviour`
  Resolution: Addressed by `feature.md §2` step 4 "Disconnect-before-
  `LINK_READY`" — pending `LINK_READY` discarded, no late delivery, fresh emit
  on next connection's CCCD-enable.
  Status: resolved

- Field: `feature.md §2 Payload Dictionary "PING" / "PONG" — payload-matching semantics`
  Issue: `feature.md` named `PING` / `PONG` but did not specify exact-byte vs
  tolerant matching, leaving the `onWrite` comparator and the malformed-
  command E2E test undefined.
  Proposal: Pin exact, case-sensitive, whitespace-free byte comparison; any
  other payload is ignored (no `PONG`, no disconnect).
  Location: `feature.md §2.Payload Dictionary "PING" / "PONG"`
  Resolution: Addressed by `feature.md §2` "Matching Semantics" — exact-byte,
  case-sensitive, no-whitespace; only the 4-byte ASCII `PING` triggers `PONG`;
  any other payload is silently ignored and the device stays ready.
  Status: resolved

## 4. Implementation Plan

> Filled by `@esp32` once §2 objections are resolved, before setting
> `status: agreed`. Respect the constraints: ≤512 KB RAM per feature, no
> >100 mA continuous draw, ESP32-WROOM-32 (this repo targets ESP32-S3
> modules per `esp32-s3/`).

All technical details excluded from `feature.md` live here. The implementation
extends the **already-present** `esp32-s3/lib/BleConnectivity/` library (which
already creates the contracted Device Information + Baby Control services,
the Firmware Revision / Command / Status characteristics, the `BLE2902` CCCD
on Status, and the `CommandCallbackHandler::onWrite` skeleton). No new service
or characteristic is added; `/contracts` is unchanged.

### Files / modules

- **`esp32-s3/include/Config.h`** (change) — add three `constexpr char[]`
  payload-token constants and one firmware-revision constant:
  - `constexpr char FIRMWARE_REVISION[] = "baby-fw-1.0.0";`
  - `constexpr char BLE_PAYLOAD_LINK_READY[] = "LINK_READY";`
  - `constexpr char BLE_PAYLOAD_PING[]      = "PING";`
  - `constexpr char BLE_PAYLOAD_PONG[]      = "PONG";`
  - Keep the existing `BLE_DEVICE_NAME = "baby"`, `BLE_SERVICE_BABY_CONTROL`,
    `BLE_CHAR_COMMAND`, `BLE_CHAR_STATUS` (they already match
    `contracts/ble/gatt-profile.yaml`).
- **`esp32-s3/lib/BleConnectivity/BleConnectivity.h`** (change) — expose
  `void emitLinkReady();` (internal use, but test-visible) and keep the
  existing `notifyStatus` / `setCommandCallback` surface. No new public
  wi-fi helpers.
- **`esp32-s3/lib/BleConnectivity/BleConnectivity.cpp`** (change) — the
  bulk of the work:
  1. Replace the hard-coded `"v0.1.0"` Firmware Revision `setValue` with
     `cfg::FIRMWARE_REVISION` (`baby-fw-1.0.0`).
  2. Add `pServer->setCallbacks(new ServerCallbacks());` in `init()` where
     `ServerCallbacks` is a `BLEServerCallbacks` subclass with `onConnect`
     and `onDisconnect` overrides.
  3. Add `pServer->advertiseOnDisconnect(true);` in `init()` so the stack
     auto-resumes advertising when the link drops (defensive: also call
     `startAdvertising()` from `onDisconnect` in case the stack flag is
     reset by a re-init path).
  4. Add a `StatusCharCallbacks : public BLECharacteristicCallbacks`
     subclass attached to the Status characteristic; override `onStatus`
     to detect the CCCD-enable event.
  5. Add a per-connection `static volatile bool linkReadyEmitted = false;`
     flag, reset to `false` in `onConnect` and `onDisconnect`.
  6. Extend `CommandCallbackHandler::onWrite` to handle `PING` inline
     **before** dispatching to the user `commandCallback`.
- **`esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp`**
  (change) — add Unity host tests for the new behaviour (see Tests below).
- **`esp32-s3/tests/e2e/requirements.txt`** (change) — add `bleak` (the
  Python BLE library used by the §6 E2E witnesses).
- **`esp32-s3/tests/e2e/bleak_conftest.py`** (new) — shared `real_ble_device`
  pytest fixture and a `pytest -m bleak` marker registration, gated off in
  simulator-only CI (Wokwi does not emulate a BLE radio).
- **`esp32-s3/tests/e2e/01_system_ready/test_ble_discover_and_connect.py`**
  (new) — bleak discover+connect+Firmware Revision read.
- **`esp32-s3/tests/e2e/02_nominal_capture/test_ping_pong_round_trip.py`**
  (new) — bleak `LINK_READY` then `PING`→`PONG` round-trip.
- **`esp32-s3/tests/e2e/03_robustness_and_limits/test_disconnect_re_advertises.py`**
  (new) — disconnect → re-advertise → reconnect → fresh `LINK_READY`.
- **`esp32-s3/tests/e2e/03_robustness_and_limits/test_scan_timeout.py`**
  (new) — scan finds nothing when device is off.
- **`esp32-s3/tests/e2e/03_robustness_and_limits/test_malformed_command_ignored.py`**
  (new) — `GARBAGE` write produces no `PONG`, link stays up, subsequent
  `PING` still works.

No changes to `esp32-s3/src/main.cpp` are required for this feature: the
`PING`→`PONG` round-trip is a BLE-link-level concern handled inside
`BleConnectivity` itself, so it does not flow through `handleBleCommand`'s
wi-fi command switch. (`main.cpp`'s existing wi-fi command path —
`PROV`/`START_SOFTAP`/`HOTSPOT`/`TRANSFER_COMPLETE` — is untouched and lives
on the `ble-wifi-connectivity` branch.)

### GATT / HTTP surface

All UUIDs/names come from `contracts/ble/gatt-profile.yaml` and the existing
`cfg::` constants in `Config.h` (which already mirror the contract):

| Service (contract name) | Service UUID | Characteristic (contract name) | Char UUID | Properties | Wiring |
|---|---|---|---|---|---|
| Device Information | `0000180a-0000-1000-8000-00805f9b34fb` | Firmware Revision | `00002a26-0000-1000-8000-00805f9b34fb` | `read` | `setValue(cfg::FIRMWARE_REVISION)` → `"baby-fw-1.0.0"` |
| Baby Control | `a1b2c3d4-1234-5678-9abc-def012345678` | Command | `a1b2c3d4-1234-5678-9abc-def012345679` | `write` | `CommandCallbackHandler::onWrite` — exact-byte `PING` → `PONG` notify; otherwise forward to user `commandCallback` |
| Baby Control | (as above) | Status | `a1b2c3d4-1234-5678-9abc-def01234567a` | `notify` | `PROPERTY_NOTIFY` + `BLE2902` CCCD; `StatusCharCallbacks::onStatus` fires `LINK_READY` on first enable per connection |

No HTTP endpoints are touched by this feature (BLE-only per `feature.md` §2
"Transport").

### Callback wiring (exact hooks)

- **`BLEDevice::init(cfg::BLE_DEVICE_NAME)`** — already present; advertises
  under the name `baby` (matches `contracts/ble/gatt-profile.yaml`
  `device_name`). No change.
- **`BLEServerCallbacks::onConnect`** — reset `linkReadyEmitted = false`.
  Do **not** push `LINK_READY` here (it would be silently dropped — the
  central has not yet subscribed to the Status CCCD).
- **`BLEServerCallbacks::onDisconnect`** — reset `linkReadyEmitted = false`;
  the `advertiseOnDisconnect(true)` flag auto-resumes advertising. Also call
  `bleConnectivity::startAdvertising()` defensively in case the stack flag
  was cleared by a prior `stopAdvertising()` path.
- **`BLECharacteristicCallbacks::onStatus` (on the Status char)** — the
  CCCD-enable hook. When the central writes the `BLE2902` CCCD to enable
  notifications, the stack fires `onStatus` with status
  `ESP_GATTS_NOTIFY / ESP_GATT_NOTIFY` (enable). On that event, if
  `!linkReadyEmitted`: set `linkReadyEmitted = true`, then
  `pStatusChar->setValue("LINK_READY"); pStatusChar->notify();`. This is the
  **only** `LINK_READY` emit path. A same-connection CCCD re-subscribe finds
  `linkReadyEmitted == true` and is a no-op — matching `feature.md` §2 step 3.
- **`BLECharacteristicCallbacks::onWrite` (on the Command char)** — read
  `std::string value = pCharacteristic->getValue();` (byte-exact, no
  null-terminator ambiguity). If `value == "PING"` (4 bytes, exact, case-
  sensitive — `std::string::operator==`), push `PONG`:
  `pStatusChar->setValue("PONG"); pStatusChar->notify();` and **return**
  (do not forward `PING` to the user `commandCallback` — it is not a wi-fi
  command). Otherwise forward `value` to `commandCallback(value)` for the
  existing wi-fi command switch; if the parser returns `UNKNOWN`, log at
  WARNING, emit nothing, and keep the link up (defensive ignore).
- **`pServer->advertiseOnDisconnect(true)`** — set once in `init()`; the
  stack resumes advertising on link drop without further app intervention.

### Data & memory

- **Per-connection state:** one `volatile bool linkReadyEmitted` (1 byte,
  BSS). Reset on `onConnect` and `onDisconnect`. No queue, no pending buffer
  — `feature.md` §2 step 4 forbids cross-connection buffering.
- **Payload tokens:** four `constexpr char[]` in `Config.h`
  (`FIRMWARE_REVISION`, `BLE_PAYLOAD_LINK_READY`, `BLE_PAYLOAD_PING`,
  `BLE_PAYLOAD_PONG`) — total ~21 bytes in flash, zero RAM.
- **BLE stack heap:** `BLEDevice::init` + two services + three tiny string
  characteristics reserves on the order of 50–100 KB of heap on ESP32-S3
  (NimBLE/ESP-IDF BLE controller + GATT server). With no `esp_camera` path
  active on this feature branch, the free-heap baseline is comfortably above
  the 512 KB per-feature RAM budget. Verify with
  `esp_get_free_heap_size()` logged at the end of `setup()`.
- **No dynamic allocation in callbacks.** `onWrite` / `onStatus` /
  `onConnect` / `onDisconnect` use only stack-local `std::string` views over
  the characteristic's existing buffer (no `new`/`malloc`/`String`
  heap churn). This carries over the heap discipline from
  `esp32-s3/examples/Esp32-CamWebsocket`.
- **Power:** BLE peripheral advertising on ESP32-S3 draws short current peaks
  well under 100 mA continuous (the radio is duty-cycled; the CPU is idle in
  `loop()`). No >100 mA continuous draw. No GPIO changes, no camera, no
  SD activity in this feature.

### Pin configuration

No GPIO changes. This feature uses only the ESP32-S3's integrated BLE radio
controller; no external GPIO is assigned or reconfigured. The existing
`cfg::ButtonPins::BUTTON` (GPIO 0) and SD_MMC pins in `Config.h` are
untouched. No RTC GPIO bank conflict (the radio is not GPIO-routed).

### Execution flow

1. **Boot** — `setup()` calls `bleConnectivity::init()`, which:
   - `BLEDevice::init("baby")` + `setMTU(128)`;
   - creates the server and attaches `ServerCallbacks` (onConnect/onDisconnect);
   - creates Device Information service, Firmware Revision char
     (`PROPERTY_READ`) with value `cfg::FIRMWARE_REVISION` (`baby-fw-1.0.0`);
   - creates Baby Control service, Command char (`PROPERTY_WRITE`) with
     `CommandCallbackHandler`, Status char (`PROPERTY_NOTIFY` + `BLE2902`)
     with `StatusCharCallbacks`;
   - `pServer->advertiseOnDisconnect(true)`;
   - starts both services.
2. **Advertise** — `bleConnectivity::startAdvertising()` (already called from
   `main.cpp::setup()`): `addServiceUUID(BLE_SERVICE_BABY_CONTROL)`,
   `setScanResponse(true)`, `setMinPreferred(0x06)`, `setMaxPreferred(0x12)`,
   `BLEDevice::startAdvertising()`.
3. **Central connects** — `ServerCallbacks::onConnect` fires: reset
   `linkReadyEmitted = false`. Do **not** notify yet.
4. **Central subscribes to Status** — central writes the `BLE2902` CCCD to
   enable notifications; `StatusCharCallbacks::onStatus` fires with the
   enable status. If `!linkReadyEmitted`: set the flag, then
   `pStatusChar->setValue("LINK_READY"); pStatusChar->notify();`. This is
   the **single** `LINK_READY` emit path per `feature.md` §2 step 2.
5. **Central reads Firmware Revision** — `client.read_gatt_char(...2a26)`
   returns `"baby-fw-1.0.0"` (connection-integrity probe).
6. **Central writes `PING`** — `CommandCallbackHandler::onWrite` reads
   `std::string value = pCharacteristic->getValue();`; `value == "PING"` is
   true (exact 4-byte ASCII); `pStatusChar->setValue("PONG"); pStatusChar->notify();`
   and return. The user `commandCallback` is **not** invoked for `PING`.
7. **Central writes a malformed payload** (e.g. `GARBAGE`, `ping`, `PING\n`)
   — `value == "PING"` is false; forward to `commandCallback(value)`; the
   parser returns `UNKNOWN`; log `LOG_WARNING(TAG_BLE, "Unknown command
   ignored: %s", value.c_str())`; emit nothing; link stays up. Matches
   `feature.md` §2 "Matching Semantics" + the defensive-handling expectation.
8. **Central disconnects** (before or after `LINK_READY`) —
   `ServerCallbacks::onDisconnect` fires: reset `linkReadyEmitted = false`;
   the `advertiseOnDisconnect(true)` flag auto-resumes advertising. No late
   `LINK_READY` delivery (the flag is cleared, the next connection starts
   fresh). Matches `feature.md` §2 steps 3–4 + step 8.
9. **Reconnect** — goto step 3; a fresh `LINK_READY` is emitted on the new
   connection's first CCCD-enable.

### Defensive programming & error handling

- **No blocking calls in callbacks.** `onWrite` / `onStatus` / `onConnect` /
  `onDisconnect` perform only `setValue`/`notify`/flag-set/log — no `delay`,
  no `BLEDevice::deinit` (the existing `TRANSFER_COMPLETE` teardown is
  deferred to `loop()` via `shutdownRequested`, unchanged).
- **Type safety.** Use `std::string` (from `BLECharacteristic::getValue()`)
  for byte-exact comparison, not Arduino `String` (which can mask trailing
  nulls). The `linkReadyEmitted` flag is `volatile` because it is written
  from the GATT-server task and read from the same task; a single-byte flag
  needs no atomic wrapper on ESP32-S3, but `volatile` documents the
  cross-callback intent.
- **Error checking.** `BLEDevice::createServer()` / `createService` /
  `createCharacteristic` return non-null on success; assert/log if null
  (defensive, low-cost). `pStatusChar` null-check before `notify` (the
  existing `notifyStatus` already does this).
- **Log format.** All BLE events log at INFO with `TAG_BLE`; malformed
  commands log at WARNING. No PII, no plaintext credentials (this feature
  carries no wi-fi credentials — those live on `ble-wifi-connectivity`).

### Tests

Unity host tests under `esp32-s3/tests/unit/test_ble_connectivity/` (extend
the existing `test_ble_connectivity.cpp`):

- `testPingMatchesExactCase` — `parse("PING")` / onWrite path produces `PONG`.
- `testPingLowercaseIgnored` — `"ping"` does not produce `PONG`.
- `testPingWithNewlineIgnored` — `"PING\n"` does not produce `PONG`.
- `testPingWithTrailingSpaceIgnored` — `"PING "` does not produce `PONG`.
- `testMalformedCommandIgnored` — `"GARBAGE"` produces no notify, no
  disconnect flag.
- `testLinkReadyFlagResetsOnDisconnect` — simulate onConnect → onStatus
  (enable) → flag set → onDisconnect → flag cleared → onConnect → onStatus
  (enable) → flag set again (exactly once per connection).
- `testLinkReadyNotReEmittedOnResubscribe` — within one connection, a second
  `onStatus` (enable) does not emit a second `LINK_READY`.

These unit tests run under the `env:wokwi`/native Unity host (no real radio
needed — they exercise the callback logic directly with mocked
`BLECharacteristic` instances). The §6 `bleak` E2E tests validate the same
behaviour on real hardware.

After implementation, run `./test.sh all` (main firmware build + test
compilation + lint, fail on HIGH defects) and document the result in
`features/2026-07-05-1542-80e4e2d7-ble-e2e-connection/negotiation.log` as a
`tested:` line. Then run `./test.sh e2e` (the bleak witnesses require a
physical ESP32-S3 — they are gated by the `pytest -m bleak` marker and
skipped in simulator-only CI) and document as `e2e_tested:`.

## 5. Commit Plan

> Ordered list of the commits `implement-feature` should produce, each a
> Conventional Commit subject (≤50 chars) plus one sentence on what it
> contains. Keep commits atomic.
> After all commits, run `./test.sh all` and document results in
> `negotiation.log`.

1. `feat(ble): set firmware revision value` — change the Device Information
   Firmware Revision characteristic value from `v0.1.0` to `baby-fw-1.0.0`
   via a new `cfg::FIRMWARE_REVISION` constant.
2. `feat(ble): resume advertising on disconnect` — add
   `pServer->advertiseOnDisconnect(true)` and a `BLEServerCallbacks`
   subclass with `onConnect`/`onDisconnect` hooks that reset the per-
   connection `LINK_READY` flag.
3. `feat(ble): emit LINK_READY on CCCD enable` — attach a
   `StatusCharCallbacks::onStatus` override to the Status characteristic so
   the first CCCD-enable of a connection pushes `LINK_READY` exactly once,
   never on the bare `onConnect` event.
4. `feat(ble): add PING to PONG responder` — extend
   `CommandCallbackHandler::onWrite` to match the exact 4-byte ASCII `PING`
   and notify `PONG` on Status, without forwarding `PING` to the wi-fi
   command callback.
5. `feat(ble): ignore malformed BLE commands` — log WARNING and emit nothing
   for any Command write that is not exactly `PING` (case/whitespace
   variants, junk); the link stays up and ready.
6. `test(ble): cover PING PONG and LINK_READY` — add Unity host tests for
   exact-byte `PING` matching, malformed-command ignore, and the
   per-connection `LINK_READY` flag lifecycle (reset on disconnect, not
   re-emitted on resubscribe).
7. `test(ble): add bleak E2E witnesses` — add the five Python `bleak` E2E
   tests under `esp32-s3/tests/e2e/` (discover+connect, `PING`→`PONG`,
   disconnect+re-advertise, scan timeout, malformed ignore) plus the
   shared `bleak_conftest.py` fixture and `bleak` entry in
   `requirements.txt`.
8. *(post-implementation)* Run `./test.sh all` (build + unit tests + lint)
   and `./test.sh e2e` (bleak witnesses on real hardware), then record
   `tested:` and `e2e_tested:` lines in `negotiation.log`.

## 6. E2E Test Plan

> End-to-End tests under `esp32-s3/tests/e2e/`, organized by user journey.
> This feature's E2E witnesses are **Python `bleak`** tests, not Wokwi serial
> tests — Wokwi does not emulate a BLE radio. Each test below requires a
> **real physical ESP32-S3 device** flashed with the feature firmware and
> within range of the host's Bluetooth radio. The existing Wokwi-based
> `conftest.py` / `device_driver.py` scaffolding is intentionally *not* used
> by these tests; they need their own `bleak`-based fixtures (and a
> `pytest -m bleak` marker / `requirements.txt` entry for `bleak`).
>
> The three existing journey folders map cleanly to this feature's user
> stories:
> - `01_system_ready/` → discoverability + connect + services discovery +
>   Firmware Revision read (boot-state / availability semantics).
> - `02_nominal_capture/` → the PING→PONG round-trip (the nominal "capture"
>   / link-evidence flow).
> - `03_robustness_and_limits/` → disconnect → resume advertising, scan
>   timeout, malformed command handling (edge cases).
>
> No new journey folder is introduced.

### 01_system_ready/test_ble_discover_and_connect.py
- **User Story**: As a user, when I scan for BLE devices, I find the
  ESP32-S3 advertising as `baby`; I can connect over GATT and discover exactly
  the contracted services and characteristics, and I can read Firmware
  Revision as a connection-integrity probe.
- **Prerequisite**: Real ESP32-S3 powered, flashed with this feature's
  firmware, advertising as `baby`. Host has a Bluetooth radio and
  `bleak` installed. Not valid under Wokwi.
- **bleak automation steps**:
  1. `device = await BleakScanner.find_device_by_name("baby", timeout=10.0)`.
  2. `async with BleakClient(device, disconnected_callback=...) as client:`
     connect.
  3. Assert `client.is_connected` is `True`.
  4. Service discovery: iterate `client.services.get_service(
     "0000180a-0000-1000-8000-00805f9b34fb")` (Device Information) and
     `client.services.get_service(
     "a1b2c3d4-1234-5678-9abc-def012345678")` (Baby Control); assert both are
     present.
  5. Within Device Information, assert a characteristic with UUID
     `00002a26-0000-1000-8000-00805f9b34fb` (Firmware Revision) exists and has
     `read` in its properties.
  6. Within Baby Control, assert characteristic UUIDs
     `a1b2c3d4-1234-5678-9abc-def012345679` (Command, `write`) and
     `a1b2c3d4-1234-5678-9abc-def01234567a` (Status, `notify`) exist with the
     expected properties.
  7. `fw = await client.read_gatt_char(
     "00002a26-0000-1000-8000-00805f9b34fb")` — connection-integrity probe.
- **Assertions**:
  - Advertised name `== "baby"` (matches `contracts/ble/gatt-profile.yaml`
    `device_name`).
  - Both contracted service UUIDs present (matches
    `contracts/ble/gatt-profile.yaml` `services[*].uuid`).
  - Firmware Revision characteristic present with `read` property.
  - Command characteristic present with `write` property.
  - Status characteristic present with `notify` property.
  - `fw` decodes to a non-empty UTF-8 string (Firmware Revision present
    and readable) — the "connection-integrity probe" of `feature.md` §2.

### 02_nominal_capture/test_ping_pong_round_trip.py
- **User Story**: As a user, once connected, I write `PING` to the Command
  characteristic and receive the `PONG` Status notification, completing the
  round-trip that proves the bidirectional link.
- **Prerequisite**: Same as `01_system_ready`; device advertising and
  connected. Not valid under Wokwi.
- **bleak automation steps**:
  1. Discover and connect as in `01_system_ready` (reuse a shared fixture).
  2. Register a notify callback on the Status characteristic:
     `await client.start_notify(
     "a1b2c3d4-1234-5678-9abc-def01234567a", on_status)`, where `on_status`
     appends received `(handle, bytearray)` to a thread-safe list.
  3. Wait for the initial `LINK_READY` notify (emitted by the device on
     connect per `feature.md` §2 Payload Dictionary). Decode the bytearray
     and assert the string `== "LINK_READY"`.
  4. Send the probe:
     `await client.write_gatt_char(
     "a1b2c3d4-1234-5678-9abc-def012345679", b"PING")`.
  5. Wait (poll the callback list, with a short timeout, e.g. 5 s) for the
     next Status notification.
- **Assertions**:
  - First Status notification decodes to `"LINK_READY"` exactly (matches
    `feature.md` §2 Payload Dictionary, `contracts/ble/gatt-profile.yaml`
    Status characteristic UUID `...567a`, `notify`, `format: string`).
  - After `PING` is written to Command UUID `...5679` (`write`,
    `format: string`), the next Status notification decodes to `"PONG"`
    exactly. This validates the bidirectional link end-to-end.

### 03_robustness_and_limits/test_disconnect_re_advertises.py
- **User Story**: As a user, if the BLE connection drops, the device resumes
  advertising so I can reconnect; the app returns to a clean state
  (mirrored by the test reconnecting).
- **Prerequisite**: Device advertising, then connected. Not valid under Wokwi.
- **bleak automation steps**:
  1. Discover and connect as above, with a `disconnected_callback` that
     records the disconnect event.
  2. `await client.disconnect()` (or break the link).
  3. Re-run discovery: `device = await BleakScanner.find_device_by_name(
     "baby", timeout=10.0)`.
  4. Reconnect (`async with BleakClient(device, ...)` — this is the resume-
     advertising assertion).
- **Assertions**:
  - The `disconnected_callback` fired (link-drop observed).
  - After disconnect, the device is rediscoverable under the name `baby`
    within the scan window (advertising resumed — matches `feature.md` §2
    "On disconnect, the device resumes advertising").
  - Reconnect succeeds and the `LINK_READY` Status notify is re-emitted on the
    new connection (clean state restored).

### 03_robustness_and_limits/test_scan_timeout.py
- **User Story**: As a user, if the device is not found within the scan
  window, the absence is observable and recoverable (mirrored by the test
  asserting the scan finds nothing when the device is off).
- **Prerequisite**: Device powered **off** (or out of range). Host
  Bluetooth radio on. Not valid under Wokwi.
- **bleak automation steps**:
  1. `device = await BleakScanner.find_device_by_name("baby", timeout=5.0)`.
  2. Do not attempt to connect if `device is None`.
- **Assertions**:
  - `device is None` after the timeout — discoverability is absent when the
    device is off, so the app can surface a recoverable "device not found"
    state as required by `feature.md` §2 Error Handling.

### 03_robustness_and_limits/test_malformed_command_ignored.py
- **User Story**: As a user, if a write to the Command characteristic is not
  the contracted `PING` token, the device ignores it defensively (no spurious
  `PONG`) rather than crashing or echoing the junk.
- **Prerequisite**: Device advertising and connected. Not valid under Wokwi.
- **bleak automation steps**:
  1. Discover and connect as above.
  2. `await client.start_notify(...567a, on_status)` and drain the initial
     `LINK_READY`.
  3. Write a malformed payload to the Command characteristic, e.g.
     `await client.write_gatt_char(...5679, b"GARBAGE")`.
  4. Optionally follow with a valid `PING` to confirm the device is still
     responsive.
- **Assertions**:
  - No `PONG` Status notification is emitted in response to `GARBAGE` (within
    a short wait window, e.g. 3 s).
  - The device does **not** drop the connection (still connected).
  - A subsequent valid `b"PING"` write does produce a `PONG` notification,
    proving the firmware ignored the bad input and stayed in a clean state.
- **Contract tie-back**: Matches `feature.md` §2 Payload Dictionary (only
  `PING` is the connection-establishment command) and the defensive-handling
  expectation; the exact ignore behaviour (log + no notify) will be
  specified in §4 once objections are resolved.

---

**E2E test list (paths planned)**:
- `esp32-s3/tests/e2e/01_system_ready/test_ble_discover_and_connect.py`
- `esp32-s3/tests/e2e/02_nominal_capture/test_ping_pong_round_trip.py`
- `esp32-s3/tests/e2e/03_robustness_and_limits/test_disconnect_re_advertises.py`
- `esp32-s3/tests/e2e/03_robustness_and_limits/test_scan_timeout.py`
- `esp32-s3/tests/e2e/03_robustness_and_limits/test_malformed_command_ignored.py`

**Hardware call-out (applies to every test above)**: `bleak` talks to a real
Bluetooth Low Energy radio on the host, so each test needs a **physical
ESP32-S3** device flashed with the feature firmware, not the Wokwi simulator
(which does not emulate the BLE radio). A shared `bleak`-based fixture
(e.g. `real_ble_device` in a `bleak_conftest.py`) and a `bleak` entry in
`esp32-s3/tests/e2e/requirements.txt` will be added at implementation time,
alongside a `pytest -m bleak` marker to gate these tests off in
simulator-only CI.

## Examples

ESP32 BLE example skeletons relevant to this feature (under
`esp32-s3/examples/arduino-esp32/libraries/BLE/examples/`):

- `esp32-s3/examples/arduino-esp32/libraries/BLE/examples/Server/Server.ino`
  — GATT server skeleton: `BLEDevice::init(<name>)`, `createServer`,
  `createService`, `start`, `BLEDevice::getAdvertising`,
  `setScanResponse(true)`, `setMinPreferred(0x06)` / `setMaxPreferred(0x12)`,
  `BLEDevice::startAdvertising()`, and `pServer->advertiseOnDisconnect(true)`
  for the resume-advertising behaviour. Reuse this skeleton with the
  advertised name set to `baby`.
- `esp32-s3/examples/arduino-esp32/libraries/BLE/examples/Notify/Notify.ino`
  — characteristic created with `PROPERTY_NOTIFY` and a `BLE2902` CCCD
  descriptor, plus `pCharacteristic->setValue(...)` to push notifications.
  Use this pattern for the Status characteristic that emits `LINK_READY` /
  `PONG`.
- `esp32-s3/examples/arduino-esp32/libraries/BLE/examples/Write/Write.ino`
  — `BLECharacteristicCallbacks::onWrite` pattern: a subclass with an
  `onWrite(BLECharacteristic*)` method that reads `pCharacteristic->getValue()`.
  Use this pattern for the Command characteristic that receives `PING` and
  emits `PONG` on Status.
- `esp32-s3/examples/arduino-esp32/libraries/BLE/examples/Scan/Scan.ino`
  — central-side scanning context only. The ESP32 is the *peripheral* in this
  feature, so this example is not directly reused in firmware, but it
  documents the scanning behaviour the Android-side app (and the `bleak`
  test) rely on.

Memory / heap-discipline reference:

- `esp32-s3/examples/Esp32-CamWebsocket` — WebSocket + camera stack that
  exercises the ESP32-S3 heap heavily; reference for measuring and budgeting
  BLE-stack heap usage against the 512 KB per-feature RAM budget. This feature
  does **not** enable the camera, so the heap baseline is lower here, but the
  discipline (measure with `esp_get_free_heap_size()`, keep large buffers
  `static`, avoid dynamic allocation in callbacks) carries over.

Open question — live-device interaction tooling:

- `https://github.com/es617/ble-mcp-server` (`ble-mcp-server`) is flagged in
  `feature.md` §5 as a possible live-device interaction aid during
  implementation/debugging. It is **not** installed as part of this feature
  and is not added as an `esp32-s3/` dependency. It is left here as an open
  question for the implementation phase to evaluate whether it helps drive
  the real device from the agent without manual nRF Connect / LightBlue
  interaction. No action is taken on it during negotiation.
