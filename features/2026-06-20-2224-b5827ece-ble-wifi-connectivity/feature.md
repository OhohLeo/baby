---
id: 2026-06-20-2224-b5827ece-ble-wifi-connectivity
title: BLE/Wi-Fi Hybrid Connection & Large Data Transfer System
status: validated
created: 2026-06-20
---

# Feature: BLE/Wi-Fi Hybrid Connection & Large Data Transfer System

## 1. Summary
This feature establishes a robust, hybrid connectivity architecture between the ESP32-S3 device and the mobile application. BLE serves as the control plane for device discovery and Wi-Fi mode orchestration, while Wi-Fi provides the high-speed data plane for transferring large files (JSON, images, binary data). The system must operate in any environment: home networks with routers, corporate networks, or completely offline/outdoor scenarios.

Three operational modes are supported:
- **Mode 1 (Station/Provisioning)**: ESP32 connects to an existing Wi-Fi router; app discovers via mDNS and transfers data over the local network.
- **Mode 2 (SoftAP/Offline)**: ESP32 creates its own Wi-Fi access point; app joins the ESP32 network and transfers data directly.
- **Mode 3 (Hotspot Routing)**: ESP32 connects to the phone's mobile hotspot; app discovers ESP32 on its own subnet and transfers data.

The system must handle edge cases (credential failures, 5GHz mismatches, OS captive portal behavior), persist credentials for auto-reconnect, and manage ESP32 memory constraints during large file streaming.

## 2. Shared Contract (firmware ↔ app)

### Hardware
- ESP32-S3 microcontroller with BLE and Wi-Fi radios
- SD card or SPIFFS storage for received data
- Mobile device with BLE and Wi-Fi capabilities

### Transport
- **Control Plane**: BLE GATT (device discovery, mode commands, status notifications)
- **Data Plane**: HTTP over Wi-Fi (chunked file uploads, status queries)
- **Direction**: Bidirectional (app→device commands, device→app status)
- **Cadence**: On-demand (user-initiated connection), event-driven (status updates)

### Data Schema

#### BLE Commands (app → device, write characteristic)
- `PROV:<ssid>,<password>` — Provision ESP32 to connect to a Wi-Fi network (Station mode)
- `START_SOFTAP` — Start ESP32 as a Wi-Fi access point (SoftAP mode)
- `HOTSPOT:<ssid>,<password>` — Connect ESP32 to a mobile hotspot (Hotspot mode)
- `TRANSFER_COMPLETE` — Signal end of data transfer; ESP32 may power down radios

#### BLE Status Notifications (device → app, notify characteristic)
- `CONNECTED:<mode>` — Wi-Fi connection established (mode: STA/AP/HOTSPOT)
- `ERROR_WIFI` — Wi-Fi connection failed (invalid credentials, timeout, 5GHz mismatch)
- `IP_READY:<ip_address>` — ESP32 has obtained an IP address and HTTP server is ready
- `TRANSFER_PROGRESS:<percent>` — Optional: progress updates during large uploads

#### HTTP Endpoints (app → device)
- `POST /upload` — Chunked file upload (multipart/form-data or raw binary stream)
- `GET /status` — Device status (connection mode, IP, RSSI, storage available)
- `GET /health` — Lightweight ping for reachability verification

#### File Naming Convention
- Received files stored as `/uploads/<timestamp>_<filename>` on SD card
- Timestamp format: `YYYYMMDD_HHMMSS` (e.g., `/uploads/20260620_222400_photo.jpg`)

### Behavior

#### Connection Flow
1. **Discovery**: App scans for ESP32 via BLE (filter by device name prefix)
2. **Command**: App sends mode command via BLE (e.g., `PROV:HomeWiFi,secret123`)
3. **Handoff**: ESP32 switches Wi-Fi mode, registers mDNS (if applicable), starts HTTP server
4. **Verification**: App discovers ESP32 IP via mDNS (or uses known SoftAP IP `192.168.4.1`)
5. **Transfer**: App uploads files via HTTP POST in chunks (e.g., 1460-byte segments)
6. **Completion**: App sends `TRANSFER_COMPLETE` via BLE; ESP32 may disable radios to save power

#### Error Handling
- **Wi-Fi Connection Timeout**: If ESP32 fails to connect within 10 seconds (invalid credentials, 5GHz network mismatch), fallback to BLE advertising and notify app with `ERROR_WIFI`
- **HTTP Upload Failure**: If chunk upload fails, app retries up to 3 times; if persistent, log error and abort transfer
- **Storage Full**: ESP32 returns HTTP 507 (Insufficient Storage); app halts upload and notifies user

#### Credential Persistence
- ESP32 stores the last successful Wi-Fi credentials (SSID + password) in non-volatile storage
- On boot, ESP32 attempts auto-reconnect to the stored network before entering BLE advertising mode
- If auto-reconnect fails, ESP32 remains in BLE advertising mode for manual provisioning

#### Memory Management
- ESP32 processes incoming HTTP chunks asynchronously in small segments (e.g., 1460 bytes)
- Each chunk is written immediately to SD card/SPIFFS to avoid RAM exhaustion
- No large in-memory buffers; streaming architecture to prevent OOM crashes

#### Power Management
- ESP32 disables SoftAP and BLE radios upon receiving `TRANSFER_COMPLETE` command
- If no data transfer occurs within a configurable idle timeout (e.g., 5 minutes), ESP32 may enter low-power mode

## 3. Verdict
- **ESP32**: Feasible. Requires BLE GATT server, Wi-Fi mode switching (STA/AP/AP_STA), HTTP server, NVS for credentials, and chunked streaming to storage. Memory constraints must be managed via async streaming.
- **UI**: Feasible. Requires BLE library (`react-native-ble-plx`), platform-specific network binding (Android `WifiNetworkSpecifier`, iOS `NEHotspotConfiguration`), mDNS discovery, and staged connection UI. New dependencies must be installed.

## 4. Acceptance Criteria
- [ ] App discovers ESP32 via BLE scan and connects automatically (no manual device picker)
- [ ] App sends `PROV:ssid,password` via BLE; ESP32 connects to Wi-Fi router and registers mDNS
- [ ] App discovers ESP32 via mDNS and uploads files over HTTP in chunks
- [ ] App sends `START_SOFTAP` via BLE; ESP32 creates Wi-Fi AP at `192.168.4.1`
- [ ] App joins ESP32 SoftAP network (with OS-specific network binding to bypass cellular)
- [ ] App uploads files to SoftAP ESP32 via HTTP POST
- [ ] App sends `HOTSPOT:ssid,password` via BLE; ESP32 connects to phone's hotspot
- [ ] App discovers ESP32 on hotspot subnet via mDNS and uploads files
- [ ] ESP32 persists Wi-Fi credentials and auto-reconnects on boot
- [ ] If Wi-Fi connection fails (timeout, invalid credentials), ESP32 falls back to BLE and sends `ERROR_WIFI`
- [ ] ESP32 streams HTTP upload chunks to SD card without OOM (no large RAM buffers)
- [ ] ESP32 disables SoftAP/BLE upon receiving `TRANSFER_COMPLETE`
- [ ] App displays staged connection progress (Detecting → Linking over Wi-Fi → Connected)
- [ ] App handles permission denial gracefully (BLE, location) with recoverable UI states

## 5. Open Questions
- Refer to `esp32_spec.md` for ESP32-side technical decisions (pin conflicts, memory layout, library choices)
- Refer to `ui_spec.md` for UI-side technical decisions (library versions, platform-specific APIs, permission lifecycle)
