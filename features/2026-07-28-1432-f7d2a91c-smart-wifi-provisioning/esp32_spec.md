---
id: 2026-07-28-1432-f7d2a91c-smart-wifi-provisioning
title: Smart Wi-Fi configuration over BLE (scan / connect / SoftAP)
spec: esp32
status: agreed
objection_count: 0
created: 2026-07-28
---

# ESP32 Review — Smart Wi-Fi configuration over BLE

## 1. Verdict

**Feasible on the ESP32-S3 (ESP32-WROOM-32 family). No device-side blockers.**

- **Hardware**: no new radio or peripheral. The Wi-Fi radio is reused for the
  one-shot scan (`SCAN_WIFI`) and the existing STA connect / SoftAP start paths.
  No new GPIO, no new I²C/I²S/SPI peripheral, no camera/SD/RGB bus interaction.
- **Memory**: the per-feature RAM footprint stays far inside the 512 KB budget.
  Scan results are not held in RAM post-format: `WiFi.scanDelete()` MUST be
  called after the SSID/RSSI read loop to free the cached scan list (see the
  reference example
  `esp32-s3/examples/arduino-esp32/libraries/WiFi/examples/WiFiScan/WiFiScan.ino:55`).
  The de-duplicated, RSSI-ordered CSV is built in a fixed-size
  `String ssids[WIFI_SCAN_MAX_NETWORKS]` array (20 × ~32 B ≈ 640 B on the
  `handleBleCommand` frame — well inside the 8 KB task stack) and emitted in a
  single `NETWORKS:` notify; no second buffer is retained.
- **Blocking-scan safety**: the ~2 s blocking `WiFi.scanNetworks(...)` runs on
  the NimBLE host task, the same task that already blocks up to
  `cfg::WIFI_CONNECT_TIMEOUT_MS` (10 s) inside `connectStation()`
  (`WifiManager.cpp:22`). The task watchdog is deinitialized in `setup()` via
  `deinitWatchdogIfActive()` (`main.cpp:430`), so there is no WDT trip risk
  from a ~2 s block. Restructuring the scan to an async event-driven model
  would be a larger change than the feature warrants and is explicitly
  out-of-scope.
- **Mode caveat (must be diagnosable)**: `SCAN_WIFI` forces `WIFI_STA`
  (`WiFi.mode(WIFI_STA)`), which **tears the SoftAP down if it is up**. The
  implementation MUST log a `WARNING` on the Wi-Fi tag naming the AP→STA
  transition *before* calling `WiFi.scanNetworks(...)` when
  `wifiManager::getMode() == WifiMode::AP`. This is acceptable for a
  provisioning-phase command (the AP is no longer needed once the app is
  choosing a real network to join) but must be visible on the serial/BLE log
  so a `SCAN_WIFI` mid-session does not look like a spontaneous AP loss.
- **Power**: no sustained >100 mA draw introduced. The Wi-Fi scan is a
  short-lived (~2 s) active radio burst, the same power profile as the existing
  `connectStation()` association attempt.
- **Contract alignment**: `contracts/ble/gatt-profile.yaml` already declares
  the renamed (`SCAN_WIFI`, `CONNECT:<ssid>:<pass>`, `START_AP`,
  `WIFI_READY:<ip>`, `WIFI_FAILED`) and new (`NETWORKS:<csv>`) vocabularies on
  the existing Command (`a1b2c3d4-…5679`) and Status
  (`a1b2c3d4-…567a`) characteristics of the Baby Control service
  (`a1b2c3d4-…5678`). No new characteristic or service — only renamed/new
  tokens on the existing ones. The double-notify success pattern
  (`CONNECTED:<mode>` then `WIFI_READY:<ip>`) and the single `WIFI_FAILED`
  failure path are already part of the GATT contract commentary.

**Verdict**: no objections (v1 + v2). feature.md is unambiguous against the
codebase and the normative GATT profile; the plan below is implementable as-is.

### v2 delta

- `STATUS` → `TRANSPORT:<kind>` is non-mutating; SoftAP + `SCAN_WIFI` MUST
  sync `currentMode` to IDLE when tearing SoftAP so STATUS / GET /status do
  not lie.
- NVS `prov_strat` (`rejoin_first` default / `scan_first`); boot fail →
  auto-scan; BLE `GET_PREF` / `SET_PREF` + HTTP `PUT /prefs`.
- Never emit `ethernet` (no PHY).

## 2. Active Objections

> None (v1 + v2). `feature.md` §2 is internally consistent, the parsing rule for
> `CONNECT:` (split on the first `:` only) is unambiguous, the
> `NETWORKS:<csv>` truncation formula and the double-notify success pattern
> are pinned verbatim in both `feature.md` §2 and
> `contracts/ble/gatt-profile.yaml`, and all the renamed opcodes
> (`PROV`→`CONNECT`, `START_SOFTAP`→`START_AP`) / status tokens
> (`IP_READY`→`WIFI_READY`, `ERROR_WIFI`→`WIFI_FAILED`) are mirrored between
> the two. v2 STATUS / TRANSPORT / PREF / provisioning_strategy are likewise
> pinned. Set `status: agreed` once §4 and §5 are filled (§5 is the Commit
> Plan, which is filled after negotiation reaches agreement; §4 is filled
> below). The frontmatter stays `under_review` until `@main` confirms the
> feature as `validated`.

## 3. Examples

Reference examples in `esp32-s3/examples/` that ground the implementation
plan:

- **`esp32-s3/examples/arduino-esp32/libraries/WiFi/examples/WiFiScan/WiFiScan.ino`**
  — canonical Arduino-ESP32 Wi-Fi scan pattern. Demonstrates
  `WiFi.scanNetworks()` returning an int count, the per-network
  `WiFi.SSID(i)` / `WiFi.RSSI(i)` / `WiFi.channel(i)` / `WiFi.encryptionType(i)`
  accessors, and — critically — the `WiFi.scanDelete()` call (line 55) that
  MUST free the cached scan list. `scanNetworks()` in this spec uses the
  tunable 4-arg overload `WiFi.scanNetworks(async=false, show_hidden=false,
  passive=false, ms_per_channel=cfg::WIFI_SCAN_MS_PER_CHANNEL)` to bound the
  ~2 s scan budget.
- *(No other examples in `esp32-s3/examples/` are touched by this feature —
  the camera, I²C/I²S, and BLE-sensor placeholders are unrelated.)*

## 4. Implementation Plan

> Configuration constants and module outlines. This is a SPEC, not
> implementation — the implementer follows the structure below. Each module
> is split so the formatting logic is unit-testable off-hardware.

### 4.1 `esp32-s3/include/Config.h`

- **Rename** payload constants to mirror the GATT contract:
  - `BLE_PAYLOAD_IP_READY` → (new constant) `BLE_PAYLOAD_WIFI_READY` =
    `"WIFI_READY"`. *There is no `BLE_PAYLOAD_IP_READY` today — the current
    `notifyIpReady()` emits a string literal `"IP_READY:"` at
    `BleConnectivity.cpp:320`. The new constant replaces that literal.*
  - `BLE_PAYLOAD_ERROR_WIFI` → (new constant) `BLE_PAYLOAD_WIFI_FAILED` =
    `"WIFI_FAILED"`. *Same situation: `notifyErrorWifi()` emits the literal
    `"ERROR_WIFI"` at `BleConnectivity.cpp:316`; the constant replaces it.*
- **Add** `constexpr char BLE_PAYLOAD_NETWORKS[] = "NETWORKS";` (note: no
  trailing `:` — the colon is concatenated in `notifyNetworks()` so the
  payload token constant matches the others, all of which are colon-free).
- **Add** scan-tuning constants next to `WIFI_CONNECT_TIMEOUT_MS`
  (`Config.h:74`):
  - `constexpr uint8_t WIFI_SCAN_MAX_NETWORKS = 20;` — cap on the SSID array
    used by `scanNetworks()` and the array declared in `main.cpp`. 20 is a
    generous bound for a 2.4 GHz environment and keeps the on-stack array
    ≤ ~640 B.
  - `constexpr uint8_t WIFI_SCAN_MS_PER_CHANNEL = 150;` — passed as the 4th
    arg to `WiFi.scanNetworks(...)`. 13 channels × 150 ms ≈ 2 s, the same
    order of magnitude as the existing `connectStation()` block.
- Do **not** add `BLE_PAYLOAD_CONNECT`, `BLE_PAYLOAD_START_AP`, etc.: the
  parser keys on string literals (`"CONNECT:"`, `"START_AP"`, `"HOTSPOT:"`)
  the same way it keys on `"PROV:"` / `"START_SOFTAP"` today; mirroring the
  existing parser style keeps the Command-side vocabulary out of `Config.h`.
  Only Status-side tokens live in `cfg::` (the existing convention —
  `LINK_READY`, `PONG`, `SLEEP`, `GOING_TO_SLEEP`, `LOG_REFUSED_MTU` are
  already there).

### 4.2 `esp32-s3/lib/WifiManager/WifiManager.{h,cpp}`

Split the radio work from the formatting so the formatting is unit-testable
off-hardware (the existing `test_wifi_manager/` tests run on the Unity host
without a Wi-Fi radio).

**New public API in `WifiManager.h`:**

```cpp
size_t scanNetworks(String* out, size_t maxCount);
String buildNetworksCsv(const String* ssids, size_t count, size_t maxBytes);
```

**`scanNetworks(String* out, size_t maxCount)` — blocking radio scan.**
Returns the number of SSIDs written into `out`. Behaviour:

1. If `getMode() == WifiMode::AP`, log `WARNING` on `TAG_WIFI` naming the
   AP→STA transition (the mode caveat from §1: `SCAN_WIFI` forces STA and
   tears the SoftAP down — must be diagnosable, see §1).
2. `WiFi.mode(WIFI_STA)`.
3. `WiFi.disconnect(false, false)` — the 2nd arg `false` = **keep NVS
   credentials** so a subsequent `autoReconnect()` can still see the stored
   SSID/pass. This mirrors the existing NVS-round-trip convention in
   `WifiManager.cpp:103-118` (`saveCredentials` / `loadCredentials`).
4. `delay(100)` — settles the mode switch before the scan, the small grace
   period the reference `WiFiScan.ino` implicitly relies on.
5. `int n = WiFi.scanNetworks(false /*async*/, false /*show_hidden*/,
   false /*passive*/, cfg::WIFI_SCAN_MS_PER_CHANNEL);`
6. Iterate `0..n-1`: read `WiFi.SSID(i)` and `WiFi.RSSI(i)`. **Drop** any entry
   whose SSID is empty (hidden networks advertise an empty SSID). **Deduplicate
   by SSID** (case-sensitive — SSIDs are byte strings, not display names; a
   second AP for the same SSID is the same network for the user's purpose).
   Keep the **strongest-RSSI-first** order: walk scan results and insert into
   `out` at the position that keeps the array sorted by RSSI descending.
   Cap the array at `maxCount` (drop additional entries beyond maxCount
   silently — they would not fit the rest of the protocol anyway).
7. **Free the scan list**: `WiFi.scanDelete()` MUST be called before
   returning, in **every** exit path (success, zero networks, scan error
   `n == -1`/`-2`). Use a deferred-style cleanup or repeat the call on each
   return — the implementer chooses; the contract is "no scan result memory
   leaks back to the heap idle pool".
8. Return the count of SSIDs written (0 if no networks found or scan error;
   the caller converts 0 to the literal `"NETWORKS:"`).

**`buildNetworksCsv(const String* ssids, size_t count, size_t maxBytes)` —
pure, unit-testable off-hardware.**

- Joins `ssids[0..count-1]` into a single `"SSID1,SSID2,..."` string.
- Append `ssids[i]` only if `used + 1 /*comma*/ + ssids[i].length() <=
  maxBytes`. **`break` on the first SSID that does not fit** — do NOT keep
  scanning for a shorter one. The list is RSSI-ordered; silently dropping
  the strongest remaining network would be worse than a clean break at the
  budget.
- No trailing comma. Empty input (`count == 0` or `ssids == nullptr`)
  → empty `String`. A single SSID longer than `maxBytes` → empty `String`
  (the SSID cannot fit at all; reporting an empty list is honest — the user
  will re-scan or use the SoftAP fallback).

> The comma-in-SSID known limitation (`feature.md` §7, `gatt-profile.yaml`
> lines 89-92) is **not** handled by `buildNetworksCsv` — the contract pins
> that the offending SSID is included as-is and a `WARNING` naming it is
> logged. The `WARNING` is emitted from `scanNetworks` (where the SSID is
> known) rather than from `buildNetworksCsv` (which is pure and has no
> logger). Scanning for SSIDs containing `,` is the runtime scan's
> responsibility.

**No changes** to `connectStation`, `startSoftAP`, `connectHotspot`,
`disconnect`, `getMode`, `getIPAddress`, `getRSSI`, `getSSID`, NVS helpers, or
`autoReconnect` — their behaviour is unchanged; only the Status tokens they
trigger (via `bleConnectivity::notifyIpReady` / `notifyErrorWifi` in
`main.cpp`) are renamed.

### 4.3 `esp32-s3/lib/BleConnectivity/BleCommandParser.{h,cpp}`

- **Rename** `CommandType::PROV` → `CommandType::CONNECT`,
  `CommandType::START_SOFTAP` → `CommandType::START_AP`.
- **Add** `CommandType::SCAN_WIFI` (positioned in the enum to match the
  contract list order: `CONNECT`, `START_AP`, `SCAN_WIFI`, `HOTSPOT`,
  `TRANSFER_COMPLETE`, `SLEEP`, `UNKNOWN` — order is cosmetic but stable).
- **`CONNECT:` parsing branch**: `input.startsWith("CONNECT:")` (8-byte
  prefix), then `String params = input.substring(8)`. Split on the **first**
  `:` only — `int idx = params.indexOf(':');` (NOT `','` — that is the
  `HOTSPOT:` branch's separator, which stays). Mirror the existing shape at
  `BleCommandParser.cpp:11-18` **including the `if (idx > 0)` guard**: when
  `CONNECT:` has no payload at all (`idx == -1`), `result.ssid` and
  `result.password` stay empty `String`s and `result.type` stays
  `CommandType::CONNECT`. The downstream `main.cpp` `CONNECT` case rejects
  an empty SSID with `notifyWifiFailed()` *before* touching the radio
  (§4.5). The `idx > 0` guard also protects against `CONNECT:` with a leading
  colon (`CONNECT::pw`), which would put `idx == 0` and parse to an empty
  SSID with `pw` as the password — same outcome: rejected by `main.cpp`.
- **`SCAN_WIFI` branch**: `else if (input == "SCAN_WIFI")` — exact match,
  mirroring the `START_AP` and `TRANSFER_COMPLETE` exact-match style. No
  payload, no parameters parsed.
- **`START_AP` branch**: `else if (input == "START_AP")`.
- **`HOTSPOT:` branch**: untouched (separator stays `,`, per `feature.md` §7
  follow-up #1). The parser does **not** unify separators under this feature.
- `TRANSFER_COMPLETE`, `SLEEP`, `UNKNOWN`: untouched.

### 4.4 `esp32-s3/lib/BleConnectivity/BleConnectivity.{h,cpp}`

- **Rename** `notifyIpReady(const String& ip)` → `notifyWifiReady(const
  String& ip)`; implementation `notifyStatus(cfg::BLE_PAYLOAD_WIFI_READY + ":"
  + ip)` (replace the current string-literal `"IP_READY:" + ip` at
  `BleConnectivity.cpp:319-321`).
- **Rename** `notifyErrorWifi()` → `notifyWifiFailed()`; implementation
  `notifyStatus(cfg::BLE_PAYLOAD_WIFI_FAILED)` (replace the current
  `"ERROR_WIFI"` literal at `BleConnectivity.cpp:315-317`).
- **Add** `void notifyNetworks(const String& csv)` → implementation
  `notifyStatus(String(cfg::BLE_PAYLOAD_NETWORKS) + ":" + csv)`. An empty
  `csv` produces the literal `"NETWORKS:"` (zero-networks sentinel per
  `feature.md` §2 / `gatt-profile.yaml` lines 87-88).
- **Add** `size_t maxNotifyPayload()` — the byte budget for **one**
  notification. Returns `min(max(mtu, 23u), 512u) - 3` where `mtu` is the
  cached negotiated MTU. Implementation:
  - The negotiated MTU is already cached by `BleLogStreaming::onNegotiatedMtu`
    (fed from both `ServerCallbacks::onConnect` at `BleConnectivity.cpp:94`
    and `ServerCallbacks::onMTUChange` at `BleConnectivity.cpp:106`). Promote
    the existing test-only accessor `BleLogStreaming::getNegotiatedMtuForTest`
    (`BleLogStreaming.h:92`) — add a **public** `uint16_t
    getNegotiatedMtu()` on the same header alongside the test alias. Keep
    `getNegotiatedMtuForTest` as a **thin alias** so the existing Unity
    tests in `test_ble_connectivity.cpp:186,192` keep compiling:
    ```cpp
    inline uint16_t getNegotiatedMtuForTest() { return getNegotiatedMtu(); }
    ```
  - `bleConnectivity::maxNotifyPayload()` calls `bleLogStreaming::getNegotiatedMtu()`
    and returns `clamp(mtu, 23u, BLE_MTU_TARGET) - 3`. The 23 lower bound is
    the BLE ATT default MTU; the 512 upper bound mirrors
    `cfg::BLE_MTU_TARGET`. The `-3` accounts for the ATT header (signed by
    the contract — `gatt-profile.yaml` line 17).
- **`notifyConnected(const String& mode)`**: unchanged signature and
  behaviour (`notifyStatus("CONNECTED:" + mode)`); only the **callers** in
  `main.cpp` change.

### 4.5 `esp32-s3/src/main.cpp`

In `handleBleCommand` (`main.cpp:75-156`):

- **Rename** the `case bleCommandParser::CommandType::PROV:` to
  `CommandType::CONNECT:` and `START_SOFTAP` to `START_AP`. The body of the
  `CONNECT` case is identical to the current `PROV` body, with two changes:
  1. **Reject empty SSID first**: `if (cmd.ssid.length() == 0) {
     bleConnectivity::notifyWifiFailed(); break; }` — placed **before**
     `wifiManager::connectSTA(...)`. The empty SSID comes from `CONNECT:`
     (no payload), `CONNECT::pw` (leading colon), or any other malformed
     form; all are rejected without touching the radio (per `feature.md` §2
     parsing rule #4 and §6 acceptance criteria).
  2. Replace `notifyIpReady` → `notifyWifiReady`, `notifyErrorWifi` →
     `notifyWifiFailed` on the success/failure paths
     (`main.cpp:107,109,119,121`).
- **Add** `case bleCommandParser::CommandType::SCAN_WIFI:`:
  ```cpp
  {
      String ssids[cfg::WIFI_SCAN_MAX_NETWORKS];
      size_t n = wifiManager::scanNetworks(ssids, cfg::WIFI_SCAN_MAX_NETWORKS);
      size_t budget = bleConnectivity::maxNotifyPayload()
                    - strlen(cfg::BLE_PAYLOAD_NETWORKS) /* 8 */
                    - 1; /* colon between NETWORKS and csv */
      bleConnectivity::notifyNetworks(wifiManager::buildNetworksCsv(ssids, n, budget));
      break;
  }
  ```
  Use `strlen` to compute the prefix length once (or, equivalently, a
  `constexpr size_t` next to the constant; the implementer chooses — both
  are correct since `BLE_PAYLOAD_NETWORKS` is `constexpr char[]`).
- **`HOTSPOT` case** (`main.cpp:125-136`): only renamed `notifyIpReady` →
  `notifyWifiReady`, `notifyErrorWifi` → `notifyWifiFailed`. Behaviour
  unchanged (it was already on the renamed-but-not-yet-CONNECT contract; it
  keeps its `,` separator and the `notifyConnected("HOTSPOT")` token, per
  feature.md).
- **Two NVS auto-reconnect call sites** at `main.cpp:340,344` (inside
  `setup()`): rename `notifyIpReady` → `notifyWifiReady`, `notifyErrorWifi`
  → `notifyWifiFailed`. No other change to the auto-reconnect path.
- **No `RgbLed` change**: `rgbLed::flashCommand()` at `main.cpp:76` already
  fires on every Command write that reaches `handleBleCommand` (PING is
  short-circuited inside `BleConnectivity.cpp::onWrite` with its own
  `flashCommand()` at line 40). `SCAN_WIFI` is a normal Command write →
  one flash per write; the §6 "exactly once per write" assertion holds. No
  new LED state is introduced.
- **No async restructure**: the blocking ~2 s scan inside `handleBleCommand`
  is intentional and consistent — `handleBleCommand` runs on the NimBLE host
  task where `connectStation()` already blocks up to 10 s
  (`WifiManager.cpp:22-24`), and the task watchdog is already deinitialized
  (`deinitWatchdogIfActive()` at `main.cpp:430`). Do NOT promote the scan
  to an async event-driven model — the change footprint would dwarf the
  feature.

### 4.6 GATT / HTTP surface

- **No new characteristic / service / endpoint.** The renamed and new tokens
  ride the existing Command and Status characteristics of the **Baby Control**
  service (`a1b2c3d4-1234-5678-9abc-def012345678`):
  - Command — `a1b2c3d4-1234-5678-9abc-def012345679` (`NIMBLE_PROPERTY::WRITE`):
    opcodes `SCAN_WIFI`, `CONNECT:<ssid>:<pass>`, `START_AP`, `HOTSPOT:`,
    `TRANSFER_COMPLETE`, `PING`, `SLEEP`.
  - Status — `a1b2c3d4-1234-5678-9abc-def01234567a` (`NIMBLE_PROPERTY::NOTIFY`):
    tokens `LINK_READY`, `PONG`, `NETWORKS:<csv>`, `CONNECTED:<mode>`,
    `WIFI_READY:<ip>`, `WIFI_FAILED`, `LOG_REFUSED_MTU:<mtu>`,
    `GOING_TO_SLEEP`.
- HTTP server, mDNS, and the Log Control / Log Stream characteristics are
  **unchanged** by this feature.

### 4.7 Data & memory (RAM footprint)

- `String ssids[cfg::WIFI_SCAN_MAX_NETWORKS]` on the `handleBleCommand` frame
  when handling `SCAN_WIFI`: 20 × `sizeof(String)` (16 B on Arduino-ESP32) =
  320 B, plus up to 20 × 32 B SSID body = 640 B in the heap-allocated
  String buffers — transient, freed at scope exit. Total per-`SCAN_WIFI`
  transient heap ≤ ~1 KB.
- Cached scan list inside `WiFi.scanNetworks()`: bounded by the Wi-Fi driver
  (~50 entries × ~64 B ≈ 3.2 KB worst case), **freed by `WiFi.scanDelete()`**
  before `scanNetworks()` returns. Cannot accumulate (the contract pins
  `scanDelete()` on every exit path).
- No new global/static buffers in `WifiManager.cpp` / `BleConnectivity.cpp`
  / `BleCommandParser.cpp` beyond the existing `currentMode` and the renamed
  `cfg::BLE_PAYLOAD_*` constants (in `.rodata`).
- **Per-feature budget**: ~1 KB transient + ~3 KB driver-cached (freed) ≪ 512
  KB. No concern.

### 4.8 Pin configuration

No pin changes. The Wi-Fi radio, RGB LED, camera, SD_MMC, and button GPIOs
are all untouched.

### 4.9 Execution flow (success path, `SCAN_WIFI`)

1. App writes `SCAN_WIFI` to Command (`a1b2c3d4-…5679`).
2. `CommandCallbackHandler::onWrite` (`BleConnectivity.cpp:25`) forwards to
   `commandCallback` (`handleBleCommand` at `main.cpp:75`). `flashCommand()`
   emits one white LED flash; `noteBleActivity()` resets the idle timer (via
   `activityCallback`); the long-press-window promotion logic runs
   unchanged.
3. `bleCommandParser::parse("SCAN_WIFI")` returns `CommandType::SCAN_WIFI`,
   empty `ssid`, empty `password`.
4. `handleBleCommand` enters the `SCAN_WIFI` case.
5. `wifiManager::scanNetworks(ssids, WIFI_SCAN_MAX_NETWORKS)`:
   - If `getMode() == AP`, log `WARNING` naming the AP→STA transition.
   - `WiFi.mode(WIFI_STA)`, `WiFi.disconnect(false, false)`, `delay(100)`.
   - `WiFi.scanNetworks(false, false, false, WIFI_SCAN_MS_PER_CHANNEL)`.
   - Iterate, drop empty SSIDs, dedupe, RSSI-sort, cap at 20.
   - `WiFi.scanDelete()`.
   - Return count.
6. `bleConnectivity::maxNotifyPayload()` → `(min(mtu, 512) − 3)` bytes.
7. `budget = maxNotifyPayload() − 8 (strlen "NETWORKS") − 1 (colon)`.
8. `wifiManager::buildNetworksCsv(ssids, n, budget)` → CSV body.
9. `bleConnectivity::notifyNetworks(csv)` → emits `NETWORKS:<csv>` on Status.
10. Break out of `switch`. `handleBleCommand` returns; the NimBLE host task is
    free for the next Command write.

### 4.10 Execution flow (success path, `CONNECT:ssid:pass`)

1. App writes `CONNECT:home:secret` to Command.
2. Parser splits on first `:` → `ssid="home"`, `password="secret"`.
3. `handleBleCommand` enters the `CONNECT` case. Empty-SSID guard passes
   (`ssid.length() > 0`).
4. `wifiManager::connectSTA(ssid, password)` blocks up to 10 s on the same
   NimBLE host task (existing `connectStation()` path, unchanged).
5. On success: `saveCredentials`, `mdnsManager::start`, `httpServer::start`,
   `notifyConnected("STA")` → `CONNECTED:STA`, `notifyWifiReady(getIPAddress())`
   → `WIFI_READY:<ip>`. Double-notify pattern preserved.
6. On failure: `notifyWifiFailed()` → `WIFI_FAILED` (single notify).

### 4.11 Tests (reference, NOT authored yet)

Additions belong in the two existing unit test folders and one existing E2E
test:

- **`esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp`**:
  - Rewrite `testParseProvCommand` (line 13), `testParseProvCommandWithSpecialChars`
    (line 19), `testParseMalformedProvCommand` (line 73) cases to the
    `CONNECT:` opcode; rename the test functions accordingly.
  - Rewrite `testParseStartSoftAPCommand` (line 26) → `testParseStartApCommand`,
    asserting `CommandType::START_AP` from `"START_AP"`.
  - Add `testParseScanWifiCommand`: `"SCAN_WIFI"` parses to `CommandType::SCAN_WIFI`
    with empty `ssid`/`password`.
  - Add `testParseConnectSplitsOnFirstColon`: `"CONNECT:home:pa:ss"` →
    `ssid="home"`, `password="pa:ss"` (password keeps the colon — the §2
    parsing rule #3 acceptance criterion).
  - Add `testParseConnectNoPayload`: `"CONNECT:"` → `CommandType::CONNECT`,
    empty `ssid`, empty `password`.
  - Add `testParseConnectLeadingColon`: `"CONNECT::pw"` → `CommandType::CONNECT`,
    empty `ssid`, `password="pw"` (parser guard; the empty SSID is rejected
    by `main.cpp`, NOT by the parser).
- **`esp32-s3/tests/unit/test_wifi_manager/test_wifi_manager.cpp`**:
  - Add a `testBuildNetworksCsv*` group covering the pure formatter:
    - In-order join (`["a","b","c"], 3, 100` → `"a,b,c"`).
    - Stops at the byte budget without a trailing comma when an SSID does not
      fit (`["a","verylongssid"], 2, 8` → `"a"`).
    - Empty input (`nullptr` or `count==0`) → empty `String`.
    - Single SSID longer than budget (`["toolong"], 1, 4` → empty `String`).
  - `scanNetworks` itself is not unit-tested (needs a Wi-Fi radio); the E2E
    path covers it.
- **`esp32-s3/tests/e2e/02_nominal_capture/test_ble_command_promotes_mode.py`**:
  - Line 74: `b"START_SOFTAP"` → `b"START_AP"`.
  - Lines 91-92: `IP_READY` / `ERROR_WIFI` assertions → `WIFI_READY` / `WIFI_FAILED`.

After implementation, run `./test.sh all` and document results in
`features/2026-07-28-1432-f7d2a91c-smart-wifi-provisioning/negotiation.log` as
`tested:` lines (per the `@esp32` agent's mandatory post-implementation step).

## 5. Commit Plan

> Ordered atomic Conventional Commit subjects, each ≤50 chars. Each commit
> keeps the tree buildable (`pio run`) and the existing tests passing
> (`./test.sh all`) — new test coverage is added last. `@main` interleaves
> these with the UI-side §5 by dependency (firmware tokens come before the
> UI clients that read them). Subject; Files; One-line description.

1. **`refactor(esp32): add wifi provisioning constants`**
   - Files: `esp32-s3/include/Config.h`
   - Add `BLE_PAYLOAD_WIFI_READY`, `BLE_PAYLOAD_WIFI_FAILED`,
     `BLE_PAYLOAD_NETWORKS`, `WIFI_SCAN_MAX_NETWORKS`,
     `WIFI_SCAN_MS_PER_CHANNEL` next to `WIFI_CONNECT_TIMEOUT_MS`.
     Pure addition — no existing code references the new labels yet, so the
     firmware still builds and existing Unity tests stay green.

2. **`feat(esp32): add scanNetworks and buildNetworksCsv`**
   - Files: `esp32-s3/lib/WifiManager/WifiManager.h`,
     `esp32-s3/lib/WifiManager/WifiManager.cpp`
   - Add the two new public methods (`scanNetworks(String*, size_t)` blocking
     radio scan with `WiFi.scanDelete()` on every exit path;
     `buildNetworksCsv` pure RSSI-ordered CSV formatter with the byte budget
     break rule). No call sites yet — the methods are unused from the firmware
     side, so build + tests stay green; commit 8 wires them in.

3. **`refactor(esp32): rename PROV and START_SOFTAP`**
   - Files: `esp32-s3/lib/BleConnectivity/BleCommandParser.h`,
     `esp32-s3/lib/BleConnectivity/BleCommandParser.cpp`,
     `esp32-s3/src/main.cpp`,
     `esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp`,
     `esp32-s3/tests/e2e/02_nominal_capture/test_ble_command_promotes_mode.py`
   - Rename `CommandType::PROV`→`CONNECT`, `START_SOFTAP`→`START_AP`; update
     main.cpp `case` labels; rewrite `testParseProvCommand*` /
     `testParseStartSoftAPCommand` to assert the new opcode (`CONNECT:` now
     splits on first `:` per §4.3 — this commit also applies that separator
     change, so the renamed tests assert `ssid`/`password` from `:`-split);
     update the E2E `b"START_SOFTAP"` byte at line 74 to `b"START_AP"`.
     Mechanical rename + the separator switch that §4.3 prescribes; parser
     tests compile against the new enum values.

4. **`feat(esp32): parse SCAN_WIFI in BleCommandParser`**
   - Files: `esp32-s3/lib/BleConnectivity/BleCommandParser.h`,
     `esp32-s3/lib/BleConnectivity/BleCommandParser.cpp`
   - Add `CommandType::SCAN_WIFI` to the enum and the exact-match
     `else if (input == "SCAN_WIFI")` branch — no payload parsed. No `main.cpp`
     case yet, so an inbound `SCAN_WIFI` falls through `handleBleCommand`'s
     default; the parser ladder shape is now contract-complete.
     Commit 10 covers this with `testParseScanWifiCommand`.

5. **`refactor(esp32): rename ble notify to wifi tokens`**
   - Files: `esp32-s3/lib/BleConnectivity/BleConnectivity.h`,
     `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp`,
     `esp32-s3/src/main.cpp`,
     `esp32-s3/tests/e2e/02_nominal_capture/test_ble_command_promotes_mode.py`
   - Rename `notifyIpReady`→`notifyWifiReady` (impl now uses
     `cfg::BLE_PAYLOAD_WIFI_READY`) and `notifyErrorWifi`→`notifyWifiFailed`
     (impl uses `cfg::BLE_PAYLOAD_WIFI_FAILED`); update all call sites in
     `main.cpp` (`CONNECT` case lines 107,109,119,121 and the NVS auto-reconnect
     sites at 340,344); update the E2E `IP_READY` / `ERROR_WIFI` assertions at
     lines 91–92 to `WIFI_READY` / `WIFI_FAILED`. Behaviour-preserving rename;
     the existing `getNegotiatedMtuForTest` alias is left untouched here (it is
     promoted in commit 7).

6. **`feat(esp32): reject empty SSID in CONNECT case`**
   - Files: `esp32-s3/src/main.cpp`
   - Add the `if (cmd.ssid.length() == 0) { bleConnectivity::notifyWifiFailed();
     break; }` guard at the top of `case CommandType::CONNECT`, before
     `wifiManager::connectSTA(...)` (per §4.5 and the `feature.md` §6
     acceptance criterion). Catches `CONNECT:`, `CONNECT::pw` and any other
     malformed payload without touching the radio.

7. **`feat(esp32): add notifyNetworks and maxNotify`**
   - Files: `esp32-s3/lib/BleConnectivity/BleLogStreaming.h`,
     `esp32-s3/lib/BleConnectivity/BleConnectivity.h`,
     `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp`
   - Add `void notifyNetworks(const String& csv)` (emits
     `cfg::BLE_PAYLOAD_NETWORKS + ":" + csv`) and `size_t maxNotifyPayload()`
     (= `clamp(mtu, 23u, BLE_MTU_TARGET) - 3`). Promote
     `bleLogStreaming::getNegotiatedMtu()` to public on `BleLogStreaming.h`,
     and reduce `getNegotiatedMtuForTest` to a thin `inline` alias so the
     existing Unity references at `test_ble_connectivity.cpp:186,192` keep
     compiling. No call sites yet — commit 8 wires them.

8. **`feat(esp32): wire SCAN_WIFI case in main.cpp`**
   - Files: `esp32-s3/src/main.cpp`
   - Add the `case bleCommandParser::CommandType::SCAN_WIFI:` block in
     `handleBleCommand`: declare
     `String ssids[cfg::WIFI_SCAN_MAX_NETWORKS]`, call
     `wifiManager::scanNetworks(ssids, WIFI_SCAN_MAX_NETWORKS)`, compute
     `budget = bleConnectivity::maxNotifyPayload() -
     strlen(cfg::BLE_PAYLOAD_NETWORKS) - 1`, call
     `wifiManager::buildNetworksCsv(ssids, n, budget)`, emit via
     `bleConnectivity::notifyNetworks(csv)`. The full `SCAN_WIFI` →
     `NETWORKS:<csv>` capability is now live on the existing Command/Status
     characteristics; no GATT surface added (per §4.6).

9. **`test(esp32): cover buildNetworksCsv off-hardware`**
   - Files: `esp32-s3/tests/unit/test_wifi_manager/test_wifi_manager.cpp`
   - Add the `testBuildNetworksCsv*` group: in-order join, byte-budget break
     without trailing comma, empty-input / `nullptr` guard, single-SSID-longer-
     than-budget case. The formatter is pure (no Wi-Fi radio), so all cases run
     on the Unity host.

10. **`test(esp32): cover SCAN_WIFI and CONNECT parsing`**
    - Files: `esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp`
    - Add `testParseScanWifiCommand` (`"SCAN_WIFI"` → `CommandType::SCAN_WIFI`,
      empty `ssid`/`password`), `testParseConnectSplitsOnFirstColon`
      (`"CONNECT:home:pa:ss"` → `ssid="home"`, `password="pa:ss"`),
      `testParseConnectNoPayload` (`"CONNECT:"` → empty fields), and
      `testParseConnectLeadingColon` (`"CONNECT::pw"` → empty `ssid`,
      `password="pw"` — the empty SSID is rejected by commit 6, not here).
      `scanNetworks` itself stays unit-test-free (radio-bound) — the E2E
      witness in commit 3 covers it.

> Atomic ordering rationale: foundation-first — constants (1) and the new
> WifiManager API (2) land before any caller; the parser renames (3) +
> `SCAN_WIFI` enum (4) precede the `notify` rename (5) so the parser ladder is
> stable when the status tokens flip; the empty-SSID guard (6) lands before the
> notifySurface additions (7) so `notifyWifiFailed` already exists when the
> guard is wired; `notifyNetworks` / `maxNotifyPayload` (7) precede `main.cpp`
> wiring (8); new unit-test coverage (9, 10) lands last so every code commit
> ships with the previously-green suite still green.

## 6. E2E Test Plan

> The single existing E2E witness in
> `esp32-s3/tests/e2e/02_nominal_capture/test_ble_command_promotes_mode.py`
> is **updated in place** (not a new file): it already exercises the
> long-press-window → PhotoWake promotion path via a SoftAP command, so it
> is updated to the renamed `START_AP` / `WIFI_READY` / `WIFI_FAILED`
> vocabulary (see §4.11). No new E2E file is required by the device-side
> scope of this feature; the QA agent (@qa) may add hostile-input E2E flows
> under `03_robustness_and_limits/` (e.g. `SCAN_WIFI` while AP is up, an
> oversized `NETWORKS:` notify) during `test-feature`.

## 7. Examples

(Same content as §3, kept here as a final consolidated reference per the
AGENTS.md "Examples Section" convention — the implementer can rely on
either section.)

- **`esp32-s3/examples/arduino-esp32/libraries/WiFi/examples/WiFiScan/WiFiScan.ino`**
  — canonical Arduino-ESP32 Wi-Fi scan pattern. Demonstrates
  `WiFi.scanNetworks()`, per-network `WiFi.SSID(i)` / `WiFi.RSSI(i)`
  accessors, and the **mandatory** `WiFi.scanDelete()` (line 55) that frees
  the cached scan list. The 4-arg tunable `scanNetworks(async, show_hidden,
  passive, ms_per_channel)` overload used in `scanNetworks()` is the same
  API; the example sketch uses the no-arg form which defaults to active,
  unhidden, ~300 ms/channel — this spec tightens to 150 ms/channel to bound
  the scan near 2 s.
- *(No other examples in `esp32-s3/examples/` are touched by this feature.)*