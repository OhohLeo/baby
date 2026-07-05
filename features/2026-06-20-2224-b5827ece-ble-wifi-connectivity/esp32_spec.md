---
spec: esp32
status: agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict

**Feasible on ESP32-S3.** The BLE/Wi-Fi hybrid connectivity feature aligns well with the ESP32-S3's dual-radio capabilities. The BLE GATT contract uses the existing `write` (Command) and `notify` (Status) characteristics correctly, and all HTTP endpoints (`/upload`, `/status`, `/health`) are already defined in `/contracts/http/openapi.yaml`.

**Key Risks (non-blocking):**

1. **RAM budget during BLE + Wi-Fi coexistence**: Combined stack usage (~193 KB worst case) is within the 512 KB SRAM budget but leaves limited headroom. Mitigated by the streaming architecture (1460-byte chunks written directly to SD, no large RAM buffers).
2. **Wi-Fi mode switching complexity**: Three modes (STA / AP / HOTSPOT) require careful state machine design with proper cleanup between transitions. Mitigated by an `enum class` state machine with explicit entry/exit actions.
3. **BLE credential transfer**: Wi-Fi passwords travel as plaintext strings in BLE characteristic payloads (`PROV:<ssid>,<password>`). This is the standard IoT provisioning pattern (ESP-IDF `wifi_provisioning`, Tuya, Google Home). BLE link-layer encryption (LE Secure Connections, default on ESP32-S3 BLE 5.0) protects credentials in transit over the air. Physical proximity (~10 m) provides an additional security boundary.

**No GPIO conflicts**: BLE and Wi-Fi use internal radios (no external pins). HTTP server, mDNS, and NVS are software-only. SD card (GPIO 38/39/40), button (GPIO 0), and camera bus remain untouched.

**No objections raised.** Technical details from `feature.md` (chunk sizes, timeouts, SoftAP IP) are elaborated in §4 Implementation Plan per the separation-of-concerns policy in `AGENTS.md`.

## 2. Active Objections

> None.

## 3. Resolved Objections

> None.

## 4. Implementation Plan

### Files / Modules

New libraries under `esp32-s3/lib/`:

| File | Purpose |
|---|---|
| `lib/BleConnectivity/BleConnectivity.h` | BLE GATT server: advertise, register services, handle Command writes, send Status notifications |
| `lib/BleConnectivity/BleConnectivity.cpp` | Implementation using Arduino `BLEDevice`, `BLEServer`, `BLECharacteristic` |
| `lib/WifiManager/WifiManager.h` | Wi-Fi mode switching (STA / AP / HOTSPOT), credential persistence via NVS, auto-reconnect |
| `lib/WifiManager/WifiManager.cpp` | Implementation using `WiFi`, `Preferences` (NVS), with 10 s connection timeout |
| `lib/HttpServer/HttpServer.h` | Async HTTP server: `/upload`, `/status`, `/health` endpoints |
| `lib/HttpServer/HttpServer.cpp` | Implementation using `ESPAsyncWebServer` with chunked streaming to SD |
| `lib/MdnsManager/MdnsManager.h` | mDNS service registration (`baby.local`) |
| `lib/MdnsManager/MdnsManager.cpp` | Implementation using `ESPmDNS` |

Modified files:

| File | Change |
|---|---|
| `include/Config.h` | Add constants: `UPLOAD_DIR`, `WIFI_CONNECT_TIMEOUT_MS`, `IDLE_TIMEOUT_MS`, `HTTP_CHUNK_SIZE`, `BLE_DEVICE_NAME`, NVS namespace/key names |
| `lib/Logger/Logger.h` | Add module tags: `TAG_BLE`, `TAG_WIFI`, `TAG_HTTP`, `TAG_MDNS` |
| `src/main.cpp` | Integrate connectivity lifecycle: boot auto-reconnect → BLE advertising → command handling → Wi-Fi mode switch → HTTP server → transfer complete → radio shutdown |
| `platformio.ini` | Add `lib_deps` for `ESPAsyncWebServer` (and transitive `AsyncTCP`); add build flags for BLE + Wi-Fi coexistence |

### GATT / HTTP Surface

#### BLE GATT (exact UUIDs from `/contracts/ble/gatt-profile.yaml`)

**Device Information Service** (already partially implemented):
- Service UUID: `0000180a-0000-1000-8000-00805f9b34fb`
- Firmware Revision char: `00002a26-0000-1000-8000-00805f9b34fb` — `[read]`, string

**Baby Control Service**:
- Service UUID: `a1b2c3d4-1234-5678-9abc-def012345678`
- Command char: `a1b2c3d4-1234-5678-9abc-def012345679` — `[write]`, string
  - Callback: `onWrite(BLECharacteristic*)` parses incoming command:
    - `PROV:<ssid>,<password>` → call `wifiManager::connectSTA(ssid, password)`
    - `START_SOFTAP` → call `wifiManager::startSoftAP()`
    - `HOTSPOT:<ssid>,<password>` → call `wifiManager::connectHotspot(ssid, password)`
    - `TRANSFER_COMPLETE` → call `connectivity::shutdownRadios()`
- Status char: `a1b2c3d4-1234-5678-9abc-def01234567a` — `[notify]`, string
  - Notifications sent:
    - `CONNECTED:STA` / `CONNECTED:AP` / `CONNECTED:HOTSPOT` — on successful Wi-Fi connection
    - `ERROR_WIFI` — on connection failure (timeout, bad credentials, 5 GHz mismatch)
    - `IP_READY:<ip>` — when HTTP server is listening (e.g., `IP_READY:192.168.1.100`)
    - `TRANSFER_PROGRESS:<pct>` — optional, during large uploads (based on bytes received vs Content-Length)

**BLE Advertising**:
- Device name: `baby` (from `gatt-profile.yaml` `device_name`)
- Advertising interval: 100 ms (standard for discoverable mode)
- Advertise Baby Control Service UUID for app filtering

#### HTTP Endpoints (exact paths from `/contracts/http/openapi.yaml`)

| Method | Path | Handler | Request | Response |
|---|---|---|---|---|
| `POST` | `/upload` | `onUpload` | `multipart/form-data` or `application/octet-stream` | `200` `UploadResult{filename, size, success}` / `507` `Error{error}` |
| `GET` | `/status` | `onStatus` | — | `200` `DeviceStatus{mode, ip, ssid?, rssi?, storage_free}` |
| `GET` | `/health` | `onHealth` | — | `200` `{status: "ok"}` |
| `GET` | `/revisions` | `onRevisions` | — | `200` `Revisions{firmware_revision, hardware_revision}` (existing) |

**Upload handler** (`/upload`):
- Uses `ESPAsyncWebServer` `onBody` / `onEnd` callbacks for streaming
- Each chunk (up to 1460 bytes from TCP MSS) is written immediately to SD via `SD_MMC`
- File path: `/uploads/YYYYMMDD_HHMMSS_<filename>` (timestamp from `esp_timer_get_time()` or NTP if available, else boot-relative)
- Returns `507` if `SD_MMC.totalBytes() - SD_MMC.usedBytes()` < incoming Content-Length
- No full-file RAM buffer; max RAM per upload = `HTTP_CHUNK_SIZE` (1460 bytes)

### Data & Memory

#### RAM Budget (vs 512 KB SRAM)

| Component | Estimated RAM | Notes |
|---|---|---|
| BLE stack (NimBLE via Arduino BLEDevice) | ~50 KB | Controller + host stack |
| Wi-Fi stack (lwIP + supplicant) | ~50 KB (STA) / ~60 KB (AP) | Time-division multiplexed with BLE |
| ESPAsyncWebServer | ~20 KB | Connection control blocks, request queues |
| mDNS responder | ~5 KB | Single service registration |
| HTTP upload streaming buffer | ~1.5 KB | 1460-byte chunk buffer (TCP MSS) |
| NVS (Preferences) | ~4 KB | 2 entries: SSID (32 B) + password (64 B) |
| FreeRTOS tasks (BLE, Wi-Fi, HTTP) | ~12 KB | 3 tasks × 4 KB stack each |
| Existing (camera, SD, logger, deep sleep) | ~40 KB | Current firmware baseline |
| **Total** | **~183 KB** | **Headroom: ~329 KB** |

PSRAM (8 MB on `realhw`) handles camera frame buffers separately; the connectivity feature stays in SRAM.

#### Key Data Structures

```cpp
// WifiManager.h
enum class WifiMode : uint8_t { IDLE, STA, AP, HOTSPOT };

struct WifiCredentials {
    char ssid[33];       // IEEE 802.11 max SSID length
    char password[65];   // WPA2 max passphrase length
};

// NVS namespace: "wifi_creds"
// NVS keys: "ssid" (string), "password" (string)
```

#### Constants (to add in `Config.h`)

```cpp
namespace cfg {
    // Upload storage directory on SD card
    constexpr char UPLOAD_DIR[] = "/uploads";

    // Wi-Fi connection timeout (ms) — feature.md §2 "10 seconds"
    constexpr uint32_t WIFI_CONNECT_TIMEOUT_MS = 10000;

    // Idle timeout before low-power mode (ms) — feature.md §2 "5 minutes"
    constexpr uint32_t IDLE_TIMEOUT_MS = 300000;

    // HTTP streaming chunk size (TCP MSS)
    constexpr size_t HTTP_CHUNK_SIZE = 1460;

    // BLE device name (from gatt-profile.yaml device_name)
    constexpr char BLE_DEVICE_NAME[] = "baby";

    // NVS namespace and keys for Wi-Fi credential persistence
    constexpr char NVS_WIFI_NAMESPACE[] = "wifi_creds";
    constexpr char NVS_WIFI_SSID_KEY[] = "ssid";
    constexpr char NVS_WIFI_PASS_KEY[] = "password";

    // SoftAP configuration
    constexpr char SOFTAP_SSID[] = "baby";
    constexpr char SOFTAP_PASSWORD[] = "babypassword";  // minimum 8 chars for WPA2
    constexpr uint8_t SOFTAP_CHANNEL = 1;
    constexpr uint8_t SOFTAP_MAX_CLIENTS = 1;
}
```

### Pin Configuration

**No new GPIO assignments required.** BLE and Wi-Fi use the ESP32-S3's internal radios:
- BLE: internal RF path (no external pins)
- Wi-Fi: internal RF path (no external pins)

**Existing pin map (unchanged):**

| GPIO | Function | Bank | Notes |
|---|---|---|---|
| 0 | Shutter button | RTC | EXT1 wakeup, INPUT_PULLUP |
| 10 | SD CS | GPIO | SD_MMC 1-bit mode |
| 11 | SD DI | GPIO | SD_MMC 1-bit mode |
| 12 | SD SCK | GPIO | SD_MMC 1-bit mode |
| 13 | SD DO | GPIO | SD_MMC 1-bit mode |
| 38 | SD CMD | GPIO | SD_MMC dedicated |
| 39 | SD CLK | GPIO | SD_MMC dedicated |
| 40 | SD D0 | GPIO | SD_MMC dedicated |

**No conflicts** with camera bus (GPIO 5, 18, etc. on Freenove board), I2C, SPI, or I2S.

### Execution Flow

```
┌─────────────────────────────────────────────────────────────────────┐
│                         BOOT SEQUENCE                               │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  1. initLogger()                                                    │
│  2. storage::initStorage()  ── SD_MMC 1-bit mode                  │
│  3. wifiManager::init()                                             │
│     ├── NVS: read stored SSID + password                            │
│     ├── If credentials exist:                                       │
│     │   ├── WiFi.mode(WIFI_STA)                                     │
│     │   ├── WiFi.begin(ssid, password)                              │
│     │   ├── Wait up to WIFI_CONNECT_TIMEOUT_MS (10 s)              │
│     │   ├── If connected:                                           │
│     │   │   ├── mdnsManager::start()  → baby.local                 │
│     │   │   ├── httpServer::start()                                 │
│     │   │   ├── bleConnectivity::notify("CONNECTED:STA")           │
│     │   │   ├── bleConnectivity::notify("IP_READY:<ip>")           │
│     │   │   └── → Enter IDLE state (BLE advertising + HTTP ready)  │
│     │   └── If failed:                                              │
│     │       ├── bleConnectivity::notify("ERROR_WIFI")              │
│     │       └── → Fall through to BLE advertising                   │
│     └── If no stored credentials:                                   │
│         └── → Fall through to BLE advertising                       │
│                                                                     │
│  4. bleConnectivity::startAdvertising()                             │
│     ├── BLEDevice::init(BLE_DEVICE_NAME)                            │
│     ├── Register Baby Control Service (0xa1b2c3d4...)               │
│     │   ├── Command char (0x...79) [write] → onWrite callback      │
│     │   └── Status char (0x...7a) [notify]                         │
│     ├── Register Device Info Service (0x180A)                       │
│     │   └── Firmware Revision char (0x2A26) [read]                 │
│     └── Start advertising (100 ms interval)                         │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│                    BLE COMMAND HANDLING                              │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  onWrite(Command char):                                             │
│    Parse payload string:                                            │
│                                                                     │
│    ┌─ "PROV:<ssid>,<password>" ─────────────────────────────────┐  │
│    │  1. Parse SSID + password from comma-delimited payload      │  │
│    │  2. wifiManager::connectSTA(ssid, password)                 │  │
│    │     ├── WiFi.mode(WIFI_STA)                                 │  │
│    │     ├── WiFi.begin(ssid, password)                          │  │
│    │     ├── Wait up to 10 s                                     │  │
│    │     ├── Success:                                            │  │
│    │     │   ├── NVS: store credentials                          │  │
│    │     │   ├── mdnsManager::start()                            │  │
│    │     │   ├── httpServer::start()                             │  │
│    │     │   ├── notify("CONNECTED:STA")                         │  │
│    │     │   └── notify("IP_READY:<ip>")                         │  │
│    │     └── Failure:                                            │  │
│    │         ├── notify("ERROR_WIFI")                            │  │
│    │         └── Remain in BLE advertising                       │  │
│    └─────────────────────────────────────────────────────────────┘  │
│                                                                     │
│    ┌─ "START_SOFTAP" ───────────────────────────────────────────┐  │
│    │  1. wifiManager::startSoftAP()                              │  │
│    │     ├── WiFi.mode(WIFI_AP)                                  │  │
│    │     ├── WiFi.softAP(SOFTAP_SSID, SOFTAP_PASSWORD,           │  │
│    │     │               SOFTAP_CHANNEL, WPA2_AUTH,              │  │
│    │     │               SOFTAP_MAX_CLIENTS)                     │  │
│    │     ├── mdnsManager::start()  (on AP interface)             │  │
│    │     ├── httpServer::start()                                 │  │
│    │     ├── notify("CONNECTED:AP")                              │  │
│    │     └── notify("IP_READY:192.168.4.1")                      │  │
│    └─────────────────────────────────────────────────────────────┘  │
│                                                                     │
│    ┌─ "HOTSPOT:<ssid>,<password>" ──────────────────────────────┐  │
│    │  1. Parse SSID + password                                   │  │
│    │  2. wifiManager::connectHotspot(ssid, password)             │  │
│    │     ├── WiFi.mode(WIFI_STA)                                 │  │
│    │     ├── WiFi.begin(ssid, password)                          │  │
│    │     ├── Wait up to 10 s                                     │  │
│    │     ├── Success:                                            │  │
│    │     │   ├── NVS: store credentials                          │  │
│    │     │   ├── mdnsManager::start()                            │  │
│    │     │   ├── httpServer::start()                             │  │
│    │     │   ├── notify("CONNECTED:HOTSPOT")                     │  │
│    │     │   └── notify("IP_READY:<ip>")                         │  │
│    │     └── Failure:                                            │  │
│    │         ├── notify("ERROR_WIFI")                            │  │
│    │         └── Remain in BLE advertising                       │  │
│    └─────────────────────────────────────────────────────────────┘  │
│                                                                     │
│    ┌─ "TRANSFER_COMPLETE" ──────────────────────────────────────┐  │
│    │  1. httpServer::stop()                                      │  │
│    │  2. mdnsManager::stop()                                     │  │
│    │  3. WiFi.softAPdisconnect(true) / WiFi.disconnect(true)     │  │
│    │  4. bleConnectivity::stopAdvertising()                      │  │
│    │  5. BLEDevice::deinit(true)                                 │  │
│    │  6. → Enter deep sleep (existing lifecycle) or IDLE         │  │
│    └─────────────────────────────────────────────────────────────┘  │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│                    HTTP UPLOAD FLOW                                   │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  POST /upload (multipart/form-data or application/octet-stream):    │
│                                                                     │
│  1. onUpload request received                                       │
│     ├── Generate filename: "/uploads/YYYYMMDD_HHMMSS_<name>"        │
│     ├── Open SD file for writing (SD_MMC.open, FILE_WRITE)          │
│     ├── Check available storage vs Content-Length                   │
│     │   └── If insufficient: return 507 {"error":"storage full"}    │
│     └── Stream chunks to SD:                                        │
│         ├── onBody: file.write(chunk, len)  // 1460 B max           │
│         ├── Track total bytes received                              │
│         └── Optionally: notify("TRANSFER_PROGRESS:<pct>")           │
│             (if Content-Length known, pct = received/total * 100)    │
│  2. onEnd: close file                                               │
│     └── Return 200 {"filename":"...","size":N,"success":true}       │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Tests

#### Unity Host Tests (`esp32-s3/tests/unit/`)

| Test Directory | What It Validates |
|---|---|
| `test_ble_connectivity/` | BLE GATT server initialization, characteristic UUID registration, command parsing (PROV, START_SOFTAP, HOTSPOT, TRANSFER_COMPLETE), notification formatting |
| `test_wifi_manager/` | Wi-Fi mode switching (STA/AP/HOTSPOT), NVS credential save/load, connection timeout behavior, auto-reconnect logic |
| `test_http_server/` | HTTP endpoint registration, `/upload` chunked streaming to SD mock, `/status` JSON response format, `/health` response, 507 on storage full |
| `test_mdns_manager/` | mDNS service registration, hostname resolution (`baby.local`) |
| `test_connectivity_config/` | Config constant validation (timeout values, chunk sizes, NVS keys, SoftAP params) |

After implementation, run `./test.sh all` to validate.

## 5. Commit Plan

> Ordered list of atomic Conventional Commit subjects (each ≤50 chars).

1. `feat(ble): add BLE connectivity service skeleton` — register Baby Control + Device Info services with Command/Status characteristics using exact contract UUIDs.
2. `feat(ble): implement command write callback parser` — parse PROV, START_SOFTAP, HOTSPOT, TRANSFER_COMPLETE from Command characteristic writes.
3. `feat(ble): add status notification helpers` — send CONNECTED, ERROR_WIFI, IP_READY, TRANSFER_PROGRESS via Status notify characteristic.
4. `feat(wifi): add WifiManager with STA/AP/HOTSPOT modes` — mode switching via WiFi.mode(), connection with 10 s timeout, SoftAP at 192.168.4.1.
5. `feat(wifi): persist credentials in NVS via Preferences` — save/load SSID+password under "wifi_creds" namespace, auto-reconnect on boot.
6. `feat(http): add async HTTP server with upload endpoint` — ESPAsyncWebServer with POST /upload streaming chunks to SD, GET /status, GET /health.
7. `feat(mdns): add mDNS service registration` — register baby.local via ESPmDNS on active Wi-Fi interface.
8. `refactor(config): add connectivity constants to Config.h` — UPLOAD_DIR, timeouts, chunk size, NVS keys, SoftAP params, new logger tags.
9. `feat(main): integrate connectivity lifecycle in setup()` — boot auto-reconnect, BLE advertising fallback, command-driven mode switching, radio shutdown on TRANSFER_COMPLETE.
10. `test(ble): cover BLE command parsing and notifications` — Unity host tests for all four commands and notification string formatting.
11. `test(wifi): cover Wi-Fi mode switching and NVS persistence` — Unity host tests for STA/AP/HOTSPOT transitions, credential save/load, timeout fallback.
12. `test(http): cover HTTP upload streaming and status endpoint` — Unity host tests for chunked upload to SD mock, 507 on full storage, JSON response schemas.
13. `docs(esp32): add BLE/Wi-Fi connectivity E2E test plan` — enumerate Wokwi E2E scenarios for all three connection modes and error paths.

## 6. E2E Test Plan

> End-to-End tests under `esp32-s3/tests/e2e/` organized by user journey.

### 01_system_ready/test_ble_advertising_boot.py
- **User Story**: System boots with no stored Wi-Fi credentials and enters BLE advertising mode.
- **Steps**: wait-serial "BLE advertising started" → delay 2000ms
- **Assertions**: "BLE advertising started" in serial log; "Baby Control Service" registered; device name "baby" visible in BLE advertise data

### 01_system_ready/test_auto_reconnect_boot.py
- **User Story**: System boots with stored Wi-Fi credentials and auto-reconnects successfully.
- **Steps**: Pre-load NVS with valid SSID/password → wait-serial "Wi-Fi connected" → wait-serial "HTTP server started"
- **Assertions**: "Wi-Fi connected (STA)" in serial log; "IP_READY" notification sent; "mDNS: baby.local" registered; no crash

### 01_system_ready/test_auto_reconnect_failure.py
- **User Story**: System boots with invalid stored credentials, fails to connect, falls back to BLE.
- **Steps**: Pre-load NVS with invalid SSID → wait-serial "Wi-Fi connection failed" → wait-serial "BLE advertising started"
- **Assertions**: "ERROR_WIFI" notification sent; "BLE advertising started" in serial log after timeout; no crash

### 02_nominal_capture/test_sta_provisioning.py
- **User Story**: App provisions ESP32 to a Wi-Fi router via BLE, then uploads a file.
- **Steps**: wait-serial "BLE advertising started" → simulate BLE write "PROV:TestWiFi,password123" → wait-serial "Wi-Fi connected (STA)" → wait-serial "HTTP server started" → simulate HTTP POST /upload with 4 KB test payload → wait-serial "Upload complete"
- **Assertions**: "CONNECTED:STA" notification; "IP_READY" with valid IP; file written to SD under `/uploads/`; HTTP 200 response with correct JSON

### 02_nominal_capture/test_softap_mode.py
- **User Story**: App starts ESP32 SoftAP via BLE, joins network, uploads a file.
- **Steps**: wait-serial "BLE advertising started" → simulate BLE write "START_SOFTAP" → wait-serial "SoftAP started" → wait-serial "HTTP server started" → simulate HTTP POST /upload → wait-serial "Upload complete"
- **Assertions**: "CONNECTED:AP" notification; "IP_READY:192.168.4.1"; SoftAP SSID "baby" visible; file written to SD

### 02_nominal_capture/test_hotspot_mode.py
- **User Story**: App connects ESP32 to phone hotspot via BLE, uploads a file.
- **Steps**: wait-serial "BLE advertising started" → simulate BLE write "HOTSPOT:MyHotspot,hotspot123" → wait-serial "Wi-Fi connected (HOTSPOT)" → wait-serial "HTTP server started" → simulate HTTP POST /upload → wait-serial "Upload complete"
- **Assertions**: "CONNECTED:HOTSPOT" notification; "IP_READY" with hotspot-subnet IP; file written to SD

### 02_nominal_capture/test_transfer_complete_shutdown.py
- **User Story**: App signals transfer complete; ESP32 shuts down radios.
- **Steps**: (after successful upload) → simulate BLE write "TRANSFER_COMPLETE" → wait-serial "Radios shutdown"
- **Assertions**: "HTTP server stopped"; "BLE deinitialized"; Wi-Fi disconnected; no crash

### 03_robustness_and_limits/test_wifi_connection_timeout.py
- **User Story**: Wi-Fi connection times out after 10 seconds; ESP32 falls back to BLE.
- **Steps**: simulate BLE write "PROV:NonExistent,badpass" → wait-serial "Wi-Fi connection failed" (within 10-12 s) → wait-serial "BLE advertising started"
- **Assertions**: "ERROR_WIFI" notification; timeout logged; BLE re-advertising; no crash or hang

### 03_robustness_and_limits/test_upload_storage_full.py
- **User Story**: Upload fails gracefully when SD card is full.
- **Steps**: Fill SD mock to near-capacity → simulate HTTP POST /upload with large payload → wait-serial "Insufficient storage"
- **Assertions**: HTTP 507 response returned; `{"error":"..."}` JSON body; no crash; BLE still active for error notification

### 03_robustness_and_limits/test_upload_malformed_command.py
- **User Story**: Malformed BLE commands are rejected without crashing.
- **Steps**: simulate BLE write "PROV:" (no credentials) → verify no crash → simulate BLE write "INVALID_CMD" → verify no crash
- **Assertions**: "Unknown command" or "Parse error" logged; BLE server remains active; no Guru Meditation Error

### 03_robustness_and_limits/test_concurrent_ble_wifi_stress.py
- **User Story**: BLE remains responsive during active Wi-Fi HTTP upload.
- **Steps**: Provision Wi-Fi via BLE → start HTTP upload (large file) → during upload, simulate BLE write "TRANSFER_PROGRESS?" → verify BLE response
- **Assertions**: BLE notification sent during upload; no watchdog reset; no heap allocation failure; upload completes successfully

### 03_robustness_and_limits/test_sd_missing_graceful.py
- **User Story**: Connectivity works but upload fails gracefully when SD card is missing.
- **Steps**: Use `diagram_no_sd.json` → boot → provision Wi-Fi via BLE → simulate HTTP POST /upload → wait-serial "SD init failed" or "Storage error"
- **Assertions**: HTTP 500 or 507 returned; error logged; BLE remains active; no crash
