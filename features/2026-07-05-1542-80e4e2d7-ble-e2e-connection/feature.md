---
id: 2026-07-05-1542-80e4e2d7-ble-e2e-connection
title: BLE E2E Connection Establishment (ESP32-S3 ↔ Android)
status: validated
created: 2026-07-05
---

# Feature: BLE E2E Connection Establishment (ESP32-S3 ↔ Android)

## 1. Summary
Establish a real, physical end-to-end BLE link between the ESP32-S3 device and an
Android phone running the Expo app, then verify that link through a complete
**scan → connect → discover → round-trip** cycle.

The device advertises itself as a discoverable BLE peripheral. The Android app scans
for it, connects over GATT, discovers the contracted services and characteristics,
and proves the bidirectional link by writing a command and receiving a status
notification back. The whole journey is covered by a Maestro E2E flow driving the
real Expo app on a physical Android phone and a Python `bleak` E2E test driving the
real ESP32-S3 device.

This feature is intentionally narrow: it only proves that the two sides can find each
other and exchange bytes. It does **not** cover Wi-Fi provisioning, large data
transfer, or any higher-level application logic — those live on the separate
`ble-wifi-connectivity` feature branch.

## 2. Shared Contract (firmware ↔ app)

### Hardware
- ESP32-S3 device acting as a BLE GATT peripheral (advertiser + server).
- Android phone acting as a BLE central (scanner + client), running the Expo app.

### Transport
- **Protocol**: BLE GATT only (no HTTP, no Wi-Fi for this feature).
- **Direction**: bidirectional — app→device via the Command (write) characteristic,
  device→app via the Status (notify) characteristic.
- **Advertising**: device advertises its presence continuously while not connected.
- **Cadence / trigger**:
  - Scan/connect/discover: user-initiated (the user opens the connect screen and
    triggers the scan).
  - Status notification: emitted on connect (readiness) and in response to a
    Command write (echo/ack).

### Advertising Contract
- The device advertises under the BLE name declared at
  `contracts/ble/gatt-profile.yaml` → `device_name` (`baby`).
- The advertised name is the single discovery filter the app uses to find the device.
- No manufacturer-specific advertising payload is required for this feature.

### GATT Surface (referenced from `/contracts`)
All UUIDs, service/characteristic names, properties and formats are defined in
`contracts/ble/gatt-profile.yaml` and are **not** restated here. The device exposes
exactly the services and characteristics declared there:
- **Device Information service** → Firmware Revision (read). Used by the app as a
  connection-integrity probe: a successful read proves the GATT discovery succeeded.
- **Baby Control service**:
  - **Command** (write) — the app writes a connection-establishment command to
    trigger a status round-trip.
  - **Status** (notify) — the device notifies the app of connection readiness and of
    the result of a Command write.

### Connection-Readiness Behaviour (high-level, no implementation detail)
1. On boot, the device begins advertising as `baby`.
2. **`LINK_READY` trigger (CCCD-gated):** `LINK_READY` is emitted on the Status
   (notify) characteristic **only after the central has enabled the Status CCCD**
   (i.e. subscribed for notifications). It must **not** be emitted on the bare
   `onConnect` link-up event, because a notify issued before the central subscribes
   is silently dropped by the stack and never reaches the app.
3. **`LINK_READY` lifecycle:** emitted **exactly once per established BLE
   connection**, gated on the first Status CCCD-enable of that connection. The
   readiness state resets on disconnect; on a subsequent reconnect the device emits a
   fresh `LINK_READY` on that connection's first CCCD-enable. It is **not**
   re-emitted on a same-connection CCCD re-subscribe.
4. **Disconnect-before-`LINK_READY`:** if the central disconnects in the window
   between link-up and CCCD-enable, any pending `LINK_READY` is discarded (no late
   delivery, no cross-connection buffering). The next connection emits a fresh one
   on its CCCD-enable.
5. The app performs a connection-integrity read on Firmware Revision to confirm
   discovery succeeded.
6. **`PING` trigger (user-initiated):** after the Firmware Revision read and after
   observing `LINK_READY`, the **user** taps a "Send PING" control on the Connected
   screen. The app writes `PING` on the Command characteristic in response. (The
   `bleak` E2E witness performs the write programmatically without a UI tap.)
7. The device acknowledges that command by emitting the `PONG` Status notification,
   completing the round-trip that proves the bidirectional link.
8. On disconnect, the device resumes advertising and the app returns to the
   "disconnected" state.

### Payload Dictionary
The E2E exchange uses short, human-readable string payloads (format `string` per the
contract) so they are observable in logs and matchers. These exact strings are the
**single source of truth** reused verbatim by the Maestro flow, the `bleak` E2E
test, and any logging on both sides.

| Direction | Characteristic (contract name) | String | Meaning |
|---|---|---|---|
| device → app | Status (notify) | `LINK_READY` | Emitted exactly once per connection, gated on the first Status CCCD-enable of that connection. Resets on disconnect; re-emitted on reconnect. |
| app → device | Command (write) | `PING` | Connection-establishment probe written by the app after the Firmware Revision read and `LINK_READY`, when the user taps "Send PING". |
| device → app | Status (notify) | `PONG` | Acknowledgement emitted in response to a Command write whose payload is exactly `PING`. |

These three strings are the only payload tokens this feature defines.

### Matching Semantics
- **Exact-byte, case-sensitive, no-whitespace matching.** The device responds `PONG`
  only to a Command write whose byte payload is **exactly** the 4-byte ASCII `PING`
  (`0x50 0x49 0x4E 0x47`). `PONG` is the literal 4-byte ASCII ack
  (`0x50 0x4F 0x4E 0x47`). Trailing/leading whitespace, alternate case, or any other
  payload is **not** acknowledged in this feature (the device ignores it gracefully,
  emits nothing, and stays in the ready state).
- `LINK_READY` is the literal 9-byte ASCII token.

### Firmware Revision (connection-integrity probe)
- Firmware Revision (Device Information → read, `string` per the contract) is a
  **non-empty UTF-8 string** (the firmware build identifier).
- For deterministic E2E, the device exposes the fixed value **`baby-fw-1.0.0`** for
  this feature's E2E witnesses; both the `bleak` test and the Maestro flow may assert
  that exact string (the UI renders a "Firmware Revision: baby-fw-1.0.0" row so Maestro
  text matchers can see it).

### Collision Avoidance
These strings are deliberately disjoint from the `ble-wifi-connectivity` feature's
reserved payload set, so the two features can coexist on the same Command/Status
characteristics without ambiguity:
- The connection-establishment command `PING` does not collide with the wi-fi
  feature's commands (`PROV:`, `START_SOFTAP`, `HOTSPOT:`, `TRANSFER_COMPLETE`).
- The connection-establishment statuses `LINK_READY` and `PONG` do not collide with
  the wi-fi feature's statuses (`CONNECTED:<mode>`, `ERROR_WIFI`, `IP_READY:<ip>`,
  `TRANSFER_PROGRESS:<percent>`). Note `LINK_READY` denotes the **BLE link** being
  ready, whereas `CONNECTED:<mode>` denotes a **Wi-Fi** connection being established;
  the two refer to different transports and must not be conflated.

### Contract Surface Decision (Option A — behavioural convention)
This feature is expressed purely as a **behavioural convention over the existing
Command (write) and Status (notify) characteristics** declared in
`contracts/ble/gatt-profile.yaml`. No new service or characteristic is added. The
existing `string`-format Command/Status pair is sufficient for a clean E2E round-trip
(app writes `PING` → device notifies `PONG`), and a `LINK_READY` notify on connect
signals readiness without requiring a dedicated Read readiness characteristic.
`/contracts` is therefore **unchanged** by this feature; it was re-validated and
lints clean.

### Error Handling
- If the app cannot find the device within a reasonable scan window, it surfaces a
  recoverable "device not found" state and lets the user retry.
- If the connection drops mid-flow, both sides must return to a clean state: the device
  resumes advertising, the app returns to the "disconnected" state.
- Permission denial (Android BLE/Location) must be handled gracefully with recoverable
  in-app prompts — never a hard crash.

### E2E Scope
Two independent E2E witnesses must pass on real hardware:
- **ESP32 side** (`esp32-s3/tests/e2e/`): a Python `bleak` test that scans by name,
  connects, discovers the contracted services/characteristics, reads Firmware Revision,
  writes the connection-establishment command, and asserts the corresponding Status
  notification — validating the device end-to-end against
  `contracts/ble/gatt-profile.yaml`.
- **Android side** (`ui/tests/e2e/android/flows/`): a Maestro flow that drives the real
  Expo app on a physical phone through the scan → connect → discover → round-trip
  journey and asserts the visible "connected" confirmation.

## 3. Verdict
- **ESP32**: Feasible. The ESP32-S3 has a working BLE stack; reference GATT server
  examples exist under `esp32-s3/examples/arduino-esp32/libraries/BLE/examples/`
  (`Server`, `Notify`, `Write`, `Scan`). Technical validation in `esp32_spec.md`.
- **UI**: Feasible (Android only — no web implementation). Reference examples exist
  under `ui/examples/` (`expo-ble-scan-advertise-example`, `BleRTKSample`,
  `BLEColorSimulator`). Technical validation in `ui_spec.md`.

## 4. Acceptance Criteria
- [ ] ESP32 advertises under the name `baby` and is discoverable by an Android BLE scan.
- [ ] ESP32 exposes the Device Information + Baby Control services exactly as declared
  in `contracts/ble/gatt-profile.yaml`.
- [ ] Android app scans, finds the device by its advertised name, and connects over
  GATT.
- [ ] Android app discovers the contracted services and characteristics.
- [ ] Android app reads Firmware Revision successfully as a connection-integrity probe; for the E2E witness the value is `baby-fw-1.0.0` and rendered as a visible row.
- [ ] On observing `LINK_READY`, the user taps "Send PING"; the app writes `PING`
  on the Command characteristic and receives the `PONG` Status notification within
  a reasonable window. Exact-byte `PING`→`PONG` matching (case-sensitive, no whitespace).
- [ ] On disconnect, the ESP32 resumes advertising; the app returns to "disconnected".
- [ ] Android app handles BLE/Location permission denial gracefully (recoverable UI).
- [ ] Android app handles "device not found" within the scan window with a recoverable
  state.
- [ ] Python `bleak` E2E test under `esp32-s3/tests/e2e/` passes on real hardware,
  validating the device end against `contracts/ble/gatt-profile.yaml`.
- [ ] Maestro Android E2E flow under `ui/tests/e2e/android/flows/` passes on a physical
  phone, driving the real Expo app through the full connection journey.

## 5. Open Questions
- **Connection-establishment payload strings**: RESOLVED by `@feature` in §2
  "Payload Dictionary" — command `PING`, ack `PONG`, connection-ready `LINK_READY`.
  Both E2E witnesses (Maestro + `bleak`) reuse these verbatim.
- **Contract additions**: RESOLVED by `@feature` — Option A chosen; no new
  service/characteristic. The feature is a behavioural convention over the existing
  Command (write) + Status (notify) characteristics; `/contracts` is unchanged.
- **`ble-mcp-server`** (`https://github.com/es617/ble-mcp-server`): mentioned as an open
  question for live-device interaction assistance during implementation. Not installed
  in this feature; flagged for `@esp32` to evaluate. Do NOT install it as part of
  scaffolding/negotiation.
- Refer to `esp32_spec.md` for ESP32-side technical decisions (BLE stack choice,
  advertising parameters, memory/power).
- Refer to `ui_spec.md` for UI-side technical decisions (BLE library choice, Android
  permission flow, Maestro flow plan).

### Negotiation Round 1 Resolutions (applied to §2 with `feature.md` only — `/contracts` unchanged, lints clean)
1. **`LINK_READY` trigger**: pinned to **first Status CCCD-enable** of a connection,
   not the bare `onConnect` event (a notify before subscribe is dropped by the stack).
2. **`LINK_READY` lifecycle**: exactly once per connection; reset on disconnect;
   re-emitted on each reconnect's CCCD-enable; not re-emitted on same-connection
   re-subscribe.
3. **Disconnect-before-`LINK_READY`**: pending `LINK_READY` discarded, no late
   delivery, fresh emit on next connection's CCCD-enable.
4. **`PING`/`PONG` matching**: exact-byte, case-sensitive, no-whitespace. Only a
   Command payload exactly `PING` triggers `PONG`; any other payload is silently
   ignored (device stays ready).
5. **`PING` trigger**: **user-initiated** via a "Send PING" control on the Connected
   screen (after Firmware Revision read + `LINK_READY`). The `bleak` witness writes
   programmatically without a UI tap.
6. **Firmware Revision value**: non-empty UTF-8 string; for the E2E witnesses the
   device exposes the fixed value `baby-fw-1.0.0`, rendered by the app as a visible
   "Firmware Revision: baby-fw-1.0.0" row.