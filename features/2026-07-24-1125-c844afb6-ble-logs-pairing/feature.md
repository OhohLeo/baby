---
id: 2026-07-24-1125-c844afb6-ble-logs-pairing
title: BLE logs pairing
status: validated   # under_review | objection_raised | agreed | validated | blocked
# Negotiation converged in 1 round. Both esp32_spec.md and ui_spec.md are
# `agreed` with objection_count: 0. On-wire values (opcodes 0x01/0x00, MTU
# 512/256 target/min, one-JSON-line-per-notify framing, idempotent Start/Stop)
# pinned as NORMATIVE in §2 + contracts/ble/gatt-profile.yaml comments and
# linted (validate-all passes). UI-internal details settled in ui_spec.md.
# Ready for implement-feature.
created: 2026-07-24
---

# Feature: BLE logs pairing

## 1. Summary
Today the app "connects" to a discovered device by issuing an HTTP request to the
device's advertised IP. This feature replaces that HTTP-fetched health check
with a **real BLE GATT pairing** and adds the ability to **stream the device's
log lines to the app over BLE**.

User-facing effect:
- Tapping **Connect** on a device pairs over BLE instead of fetching `http://ip`.
- Once paired, the device card shows the **Bluetooth icon in green** and the
  **Wi-Fi icon** (present-only — confirming the device's Wi-Fi radio exists), in
  both the `DeviceCard` (Settings screen) and the `DeviceRow` (devices bottom
  sheet). When **not** paired, neither a green BT icon nor a Wi-Fi icon is shown.
- For a BLE-paired device, the Settings screen gains a new **Logs** section with a
  Start/Stop toggle and a scrollable log view populated from BLE notifications.
- Disconnecting clears pairing status, hides the Wi-Fi icon, and discards any
  received log data in the UI; streaming is implicitly stopped.

This feature is intentionally scoped to **pairing + log streaming**: it does not
introduce a Wi-Fi-state characteristic (the Wi-Fi icon is present-only), and it
removes the obsolete HTTP transport path from `handleConnect`.

## 2. Shared Contract (firmware ↔ app)
> Drafted by `@feature`. The **single source of truth for the on-wire contract**
> is `contracts/ble/gatt-profile.yaml`; this section is an authoritative,
> non-normative summary. All technical detail (characteristic UUIDs, opcode byte
> values, MTU value, buffer sizes, fragment reassembly) belongs in
> `esp32_spec.md` / `ui_spec.md`, not here. The HTTP contract (`contracts/http/openapi.yaml`)
> no longer carries a `/health` path; connectivity is established over BLE.

### Hardware
- ESP32-S3 with its existing BLE controller and Wi-Fi radio. No new GPIO,
  sensors, or peripherals.

### Transport
- Protocol: **BLE GATT only** for this feature. The HTTP fetch-health path
  (`fetchHealth("http://${ip}")`) is removed from the connect flow; no `/health`
  endpoint remains in the HTTP contract.
- Direction: bidirectional — app→device commands to start/stop streaming;
  device→app log line notifications.
- Cadence / trigger: on-demand Start/Stop; thereafter notification-driven log
  delivery.

### Data Schema (on-wire, NORMATIVE)
The Baby Control GATT service gains two new characteristics (see
`contracts/ble/gatt-profile.yaml` for UUIDs, properties, format, and the
authoritative comment-pinned values summarized here). The values below are the
**single source of truth** both sides must mirror:
- **Log Control** — app→device, writable, `uint8` opcode:
  - `START = 0x01` (begin streaming); `STOP = 0x00` (halt streaming).
  - `0x02–0xFF` = unknown opcode → device logs a WARNING and ignores (no NACK;
    writes are write-without-response-class).
- **Log Stream** — device→app via notifications, `string` UTF-8:
  - Exactly **one complete JSON log line per notification**, UTF-8, terminated
    by a trailing `\n`.
  - **No coalescing** — one `notify()` per log line.
  - Max payload = `min(negotiated_MTU, 512) - 3` bytes; a line exceeding the
    cap is **truncated and still `\n`-terminated** (lossy, never corrupt).
  - The app reassembles by buffering until it sees `\n`; the app MUST support
    a buffered line length of **512 bytes**.
- **MTU** — the device negotiates the BLE MTU upward to a **target of 512** and
  a **minimum of 256**; the device **REFUSES to start streaming** (and logs a
  WARNING) if the negotiated MTU is `< 256`. The app reads the negotiated MTU
  from the platform after connect; it does not independently request a
  different value (it MAY call the platform's MTU request as a fallback on
  Android, never on iOS — UI-internal detail settled in `ui_spec.md`).

### Behavior
- **Pairing:** `handleConnect` performs a lightweight BLE GATT pairing
  (`ble.connect` + service/characteristic discovery) instead of the removed
  HTTP `fetchHealth("http://${ip}")` path. Pairing failure is logged and the
  app proceeds gracefully (no crash; device remains in the discovered list).
- **Scope of the HTTP removal:** this feature removes the `fetchHealth` call
  from `handleConnect` only. The separate Wi-Fi provisioning flow
  (`connection-manager.connect`, which itself calls `fetchHealth` and is
  currently **not invoked from any UI screen**) is intentionally left in place
  and untouched; whether to prune that dead path is a future concern, not this
  feature. Removing `/health` from `contracts/http/openapi.yaml` is therefore
  recorded as cleanup accompanying this feature; the stale `fetchHealth` call
  inside `connection-manager` is pre-existing dead code and out of scope.
- **Status icons:** BT icon turns green on successful pairing. Wi-Fi icon
  appears only once paired — present-only (the device's Wi-Fi radio exists),
  NOT a live connected/disconnected indicator. Reflected in both `DeviceCard`
  (Settings) and `DeviceRow` (devices sheet). When not paired, neither a green
  BT icon nor a Wi-Fi icon is shown. (UI type-model and `ConnectionIcons`
  render rules are UI-internal and settled in `ui_spec.md`.)
- **Streaming Start:** the app writes `0x01` to the Log Control characteristic;
  the device (having negotiated a suitable MTU) begins delivering UTF-8 log
  lines via Log Stream notifications.
- **Streaming Stop:** the app writes `0x00`; notifications cease.
- **Idempotency / re-entrancy (NORMATIVE):**
  - `START` while already streaming = idempotent no-op (no stream-cursor reset;
    device logs an INFO "Start ignored: already streaming").
  - `STOP` while idle = idempotent no-op (device logs an INFO "Stop ignored:
    not streaming").
- **Disconnect:** pairing state is cleared (BT/Wi-Fi icons revert), the in-app
  log view is discarded, and streaming is implicitly stopped (device-side stop
  on disconnect is permitted). The in-app log-buffer cap, eviction policy, and
  teardown order are UI-internal and settled in `ui_spec.md`.

### Error handling
- Pairing failure: log and proceed gracefully (no crash).
- Streaming failures / malformed fragments: handled per spec-level decisions
  (esp32_spec / ui_spec).
- Disconnect: clean teardown of UI state; no leftover notifications consumed.

## 3. Verdict
- **ESP32**: TBD — refer to `esp32_spec.md` for technical validation.
- **UI**: TBD — refer to `ui_spec.md` for technical validation.

## 4. Acceptance Criteria
- [ ] Tapping Connect on a device pairs over **BLE GATT** (no HTTP fetch).
- [ ] On successful pairing, BT icon shown green in both `DeviceCard` and
      `DeviceRow`; Wi-Fi icon shows the device's Wi-Fi radio is present.
- [ ] When **not** paired, no green BT icon and no Wi-Fi icon are shown.
- [ ] A Logs section appears on the Settings screen only when a device is
      BLE-paired, with a Start/Stop toggle and a scrollable log view.
- [ ] Start begins delivery of MTU-sized log notifications; the log view
      populates with received UTF-8 fragments.
- [ ] Stop halts notifications.
- [ ] Disconnect resets icon status (BT/Wi-Fi) and discards the in-app log view;
      streaming is implicitly stopped.
- [ ] Pairing failure is logged and does not crash the app.

## 5. Open Questions
> All on-wire questions were resolved during negotiation and pinned as
> NORMATIVE in §2 and in `contracts/ble/gatt-profile.yaml` comments:
> - Log Control opcodes: `START=0x01`, `STOP=0x00`; unknown opcodes ignored.
> - MTU: target 512, minimum 256 (refuse streaming below 256); fragment cap
>   `min(MTU,512)-3`.
> - Log Stream framing: one JSON line per notification, UTF-8 `\n`-terminated,
>   no coalescing; over-cap lines truncated+terminated; app buffers ≤512 B.
> - Idempotency: duplicate START = no-op (no cursor reset); STOP-while-idle =
>   no-op.
> - `handleConnect` scope: replaced with lightweight BLE pairing; the full
>   Wi-Fi provisioning flow (`connection-manager.connect`) is left untouched
>   and out of scope; the stale `connection-manager` `fetchHealth` call is
>   pre-existing dead code.
>
> Remaining UI-internal details (deferred to `ui_spec.md`, not on-wire):
> - BLE client (already `react-native-ble-plx@^3.5.1`); extend `ble.ts`.
> - Log-view render coalescing, buffer cap + eviction, virtualization choice.
> - Disconnect teardown order + Log Stream unsubscription.
> - `Device` type-model extension for paired/present-only icon semantics.
> - Localization strings + accessibility labels for the Logs section.