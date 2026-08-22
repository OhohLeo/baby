---
spec: esp32
status: objection_raised   # under_review | objection_raised | agreed
objection_count: 1
---

# ESP32 Review — Local high-speed connection

## 1. Verdict

**Feasible, and largely already true.** The device-side capability the feature asks for exists and
is shipping: `WifiMode::HOTSPOT` and the `HOTSPOT:<ssid>,<password>` opcode reach the same radio
path as `CONNECT:`, and the LED, timeout and teardown behaviour the feature describes are already
implemented.

The one thing that is genuinely new is a *statement* rather than code: **all three network kinds
are one code path.** `beginConnect()` accepts only `STA` or `HOTSPOT`, and the two differ solely in
the label stamped on success and the `WifiMode` recorded — the radio call is
`WiFi.mode(WIFI_STA); WiFi.begin(ssid, password)` either way. A household router, the user's
Personal Hotspot and an Android LocalOnlyHotspot are indistinguishable from here, and the firmware
does not try to distinguish them.

One objection remains open (§2). Two more were raised and resolved by the requester (§3).

## 2. Active Objections

- Field: "Define connection timeouts, **retry limits**, and status reporting"
  Issue: There are deliberately NO retries, and specifying limits would change behaviour that was
  chosen on purpose. `beginConnect()` makes exactly ONE attempt bounded by
  `cfg::WIFI_CONNECT_TIMEOUT_MS` (60 000 ms), with `WiFi.setAutoReconnect(false)`. The existing
  comment states the intent: *"No driver-initiated reconnects: a dropped link is reported and stays
  down until the app asks again. (The driver still retries ONCE on the first failed association
  regardless of this flag — that single retry lands inside our own `WIFI_CONNECT_TIMEOUT_MS`
  window, so the UI still sees one piloted attempt with one terminal outcome.)"* Adding device-side
  retries would also multiply the worst case a user waits before seeing any feedback, on a device
  with no screen.
  Proposal: specify the single-attempt contract as normative (§4.2) and leave retrying to the app,
  where it already lives and where a human can see it — the manual form re-scans up to
  `WIFI_AUTO_RESCAN_MAX` (2) times with backoff, and the user can simply tap again.
  Location: task brief §3 ("connection timeouts, retry limits")
  Status: open

## 3. Resolved Objections

- Field: "SoftAP remains an ultimate safety fallback if BLE provisioning fails completely"
  Issue: There is no SoftAP to fall back to. It was removed from firmware, app, contracts and tests
  earlier in this feature at the requester's explicit instruction. `WifiMode` is
  `{ IDLE, STA, HOTSPOT }`; `START_AP` now parses as `UNKNOWN` (pinned by
  `testParseStartApIsNowUnknown`); the `SOFTAP_SSID` / `_PASSWORD` / `_CHANNEL` / `_MAX_CLIENTS` /
  `_STA_INACTIVE_TIMEOUT_S` constants are gone. Re-adding it is **not a revert**: the
  surface-lifetime pump was generalised on top of the removal, the switch revert-ladder was
  replaced by a coexistence window, and the AP station-event machinery no longer exists. It would
  also reintroduce the reason it was removed — a network with no internet, which a phone treats as
  broken.
  Proposal: BLE advertising is the safety net, and already fills the role (§4.5).
  Location: feature.md §2 fallback ladder
  Status: resolved — requester chose BLE advertising as rung 4.

- Field: `wifi_credentials_write` / `wifi_state_notify` / `wifi_scan_request` / `wifi_scan_results`
  Issue: All four already exist as opcodes and tokens on the two characteristics the profile
  defines, so adding them as separate characteristics would create two ways to do one thing: two
  parsers to keep in sync, an ordering hazard when both are used, an app that must choose a channel
  per firmware version, and additional GATT table RAM. The requested "Mode Flag" is already
  expressed as **opcode identity** — `CONNECT:` means STA, `HOTSPOT:` means phone-hosted.
  Proposal: specify the semantics on the existing Command + Status pair; no new UUIDs.
  Location: task brief §4 (BLE GATT contracts)
  Status: resolved — contract updated with normative notes instead of new characteristics.

## 4. Implementation Notes

Shipping behaviour, written down. No firmware work follows from this document except the two
comment fixes in §4.7.

### 4.1 Credential handling — BLE write to association

`BleCommandParser::parse()` → `commands::handleBleCommand()` → `transport::queueConnect()` /
`queueHotspot()` → drained by `loop()`.

**Radio work never runs on the NimBLE host task.** Its stack is ~4 KB
(`CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE`) and `logger::log` alone parks ~1 KB of arrays on the
frame, so the GATT `onWrite` callback only *queues*; `processPendingWifiOp()` executes on the
Arduino loop task. This is the same deferral the shutdown request uses and is not optional.

Parsing is separator-asymmetric and deliberately so: `CONNECT:` splits on the first `:`,
`HOTSPOT:` on the first `,`. A hotspot password may therefore contain `,` but its SSID may not —
the mirror image of the `CONNECT:` rule. Unifying them is tracked as follow-up; changing it here
would silently break every app version in the field.

An empty SSID is malformed: the device emits `WIFI_FAILED` **without touching the radio**. Same for
a refused queue (another radio op already in flight).

Credentials are never persisted — `WiFi.persistent(false)` before every `WiFi.begin`, so the driver
cannot copy them into `nvs.net80211`. Nothing about a connection survives a power cycle, by design.

### 4.2 Timeouts and the single-attempt contract (see §2)

| Bound | Value | Why |
|---|---|---|
| `WIFI_CONNECT_TIMEOUT_MS` | 60 000 ms | Association + DHCP. Matches Arduino-ESP32's own `waitForConnectResult(60000)` default; 10–25 s was too short and produced `ASSOC_LEAVE` after a false timeout. |
| `WIFI_SURFACE_IDLE_TIMEOUT_MS` | 120 000 ms | Six consecutive missed 20 s status polls. Deliberately equal to `IDLE_TIMEOUT_MS`. |
| `WIFI_TEARDOWN_GRACE_MS` | 2 000 ms | Final ACKs/FINs after "the surface must go down". |
| `BLE_SWITCH_WAIT_LINK_READY_MS` | 30 000 ms | Bounded coexistence window; matches the contract's ≤ 30 s cap so the app's timeout can too. |

One attempt, one terminal outcome. Coex is biased toward Wi-Fi *before* `WiFi.begin` — under a live
GATT session the default arbiter starves DHCP after `STA_CONNECTED`, giving association without an
IP and then a false timeout.

### 4.3 Status reporting — exact token order

**Success** (`finalizeWifiBringUp`), in this order and no other:

1. `CONNECTED:<STA|HOTSPOT>` — the mode the app asked for, echoed back
2. `WIFI_READY:<ip>` — the address the app will use
3. `TRANSPORT:<wifi_sta|wifi_hotspot>`
4. …**then** `bleConnectivity::teardown()`

**The ordering is normative, not stylistic.** `teardown()`'s notifier quiesce plus the
`BLE_NOTIFY_FLUSH_MS` (1 200 ms) window is what puts those three PDUs on the air; emitted after it,
all three die inside `nimble_port_stop()` and the app never learns the IP.

**Failure**: a single `WIFI_FAILED`, with **no reason code**. The device does not know why — the
driver reports a timeout, not a cause — and inventing a taxonomy it cannot populate would be worse
than silence. No `TRANSPORT:` is emitted, because the active transport never changed. There is no
automatic scan fallback: scanning is on request only.

### 4.4 Scan

`SCAN_WIFI` → up to `WIFI_SCAN_MAX_NETWORKS` (20) SSIDs, deduplicated, strongest RSSI first,
comma-joined, truncated to one notification. Two facts the app must handle and which are now
normative in the contract:

- **The same `NETWORKS:` is emitted up to three times**, ~250 ms apart. After `SCAN_DONE` the
  shared radio is still Wi-Fi-biased and a single Status notify is frequently lost. The app must be
  idempotent on it.
- **A failed scan is indistinguishable from an empty one** — both produce the literal `NETWORKS:`.
  There is no scan-failure token. The remedy is identical (offer a rescan), which is why this has
  not earned one, but the app must not report "no networks in range" as fact.

Scanning while associated does **not** disconnect. Scanning from idle takes a 400 ms settle first —
100 ms yielded `WIFI_SCAN_FAILED (-2)` after an `ASSOC_LEAVE`.

### 4.5 The safety net — feature.md rung 4 (replaces SoftAP)

The device is never unreachable, because BLE advertising is its resting state. Four routes lead
back to it:

1. `POST /bluetooth` or `SWITCH:ble` — the app asks; BLE comes up *beside* the kept Wi-Fi link and
   the old one is dropped only once the app subscribes on the new one. A failed switch therefore
   costs nothing: Wi-Fi was never touched.
2. **The Wi-Fi surface teardown path** — idle timeout or link loss → `shutdownWifiSurface()` →
   `bleConnectivity::init()` + `startAdvertising()`. This covers **every** Wi-Fi mode; before this
   feature only a SoftAP had an idle bound at all.
3. **The physical long press** — `handleButtonWhileAwake()` → `openBleWindowOrForceLow()`. With
   Wi-Fi up it runs the same path as `POST /bluetooth`; with no Wi-Fi it starts advertising. It
   never raises an access point.
4. **Idle-timeout deep sleep**, whose next wake advertises.

### 4.6 Status light

Already correct, and already identical for both Wi-Fi kinds:

| Phase | State | Visual |
|---|---|---|
| `SCAN_WIFI` / `CONNECT:` / `HOTSPOT:` in flight | `WifiProvisioning` | green blink |
| Associated, surface up | `WifiConnected` | solid green |
| Failed, or torn down | `BleConnected` / `BleAdvertising` | solid blue / blue blink |

Two properties that could regress silently:

- **The colour tracks the active transport, not the mode.** Green means Wi-Fi; blue means BLE.
  Hotspot and household network are both green because the device cannot tell them apart — the
  distinction is the app's to make.
- **The blink is non-blocking**, pumped by `tick()` from `loop()`, unlike `BootFlash` /
  `SelfTestFail` / `SleepFade` which block inside `set()`. It must therefore never be driven from
  the NimBLE host task — the same constraint as §4.1.

### 4.7 Work actually required

- `RgbLed.h` — the provisioning-blink comment still listed the removed `START_AP`. Fixed.
- Cross-references into `contracts/ble/gatt-profile.yaml` were by **line number** and had already
  rotted. Replaced with section names, which do not. (`BleCommandParser.cpp`, `BleConnectivity.h`,
  `BleConnectivity.cpp`, `PowerSession.cpp`, `CommandSurface.cpp`, `BleLogStreaming.h`, two unit
  tests, and `ui/src/constants/ble.ts`.)
- `WifiManager.cpp` — one stale sentence in the no-credential-storage note still says "`START_AP`
  needs none". Cosmetic; left for the next pass through that file.

### 4.8 Tests

No new firmware tests. The behaviour specified here is already covered:
`testParseStartApIsNowUnknown` pins the AP removal; `test_wifi_manager` covers `buildNetworksCsv`
truncation and the rollover-safe deadline arithmetic; `test_rgb_led` drives the LED state machine
on a fake clock; `tests/e2e/03_robustness_and_limits/test_switch_ble_timeout_keeps_wifi.py` pins
the coexistence window.

Gate: `cd esp32-s3 && ./test.sh all`.

## 5. Examples

- `esp32-s3/lib/WifiManager/WifiManager.cpp` — `beginConnect()`, where STA and HOTSPOT converge.
- `esp32-s3/src/Transport.cpp` — `finalizeWifiBringUp()` (token order before teardown),
  `processWifiSurfaceLifetime()` (the generalised idle bound).
- `esp32-s3/src/PowerSession.cpp` — `openBleWindowOrForceLow()`, the physical escape hatch.
- `esp32-s3/lib/RgbLed/RgbLed.cpp` — `onWifiProvisioning()` / `onWifiConnected()` / `onWifiIdle()`.
