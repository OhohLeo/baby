---
id: 2026-07-28-1432-f7d2a91c-smart-wifi-provisioning
title: Smart Wi-Fi configuration over BLE (scan / connect / SoftAP)
status: validated
created: 2026-07-28
---

# Feature: Smart Wi-Fi configuration over BLE (scan / connect / SoftAP)

## 1. Summary

The device is provisioned onto Wi-Fi over BLE today, but the app has no way to
*discover* which networks the device can see, never sends the existing
provisioning commands, silently drops the firmware's IP/error notifications,
and hardcodes the device IP. This feature closes those gaps end-to-end:

- The app inspects its own network connectivity and chooses **Station mode**
  (host on Wi-Fi/ethernet) or **SoftAP mode** (host on cellular/offline)
  automatically.
- In Station mode the app triggers a Wi-Fi scan over BLE, presents the returned
  SSIDs, collects a password, and tells the device to connect to the chosen
  network.
- In SoftAP mode the app starts the device's access point and shows the SSID
  and password the user must join.
- The app learns the device's real IP from a BLE notification (instead of
  hardcoding it), then validates reachability using the existing health
  endpoint.
- Opcodes and status tokens already in use are **renamed** to a clearer
  vocabulary; two new tokens (`SCAN_WIFI` / `NETWORKS:`) extend the protocol.

User-visible behaviour:
- **Host on Wi-Fi/ethernet**: the app auto-sends a Wi-Fi scan over BLE, shows
  the returned SSIDs in a dropdown, collects the password, and connects. The
  device's router-assigned IP and a healthy `GET /health` response are
  surfaced.
- **Host on cellular/offline**: the app auto-starts the SoftAP and shows the
  `baby` / `babypassword` credentials so the user can join the access point.
  The device reports the AP IP (`192.168.4.1`).
- A wrong password surfaces a `connection_failed` notification after ~10 s.

The HTTP server is **unchanged** by this feature — only the BLE command /
status vocabularies and the app's provisioning flow change.

## 2. Shared Contract (firmware ↔ app)

The canonical contract is `contracts/ble/gatt-profile.yaml` (BLE GATT) and
`contracts/http/openapi.yaml` (HTTP). The HTTP server is unchanged; the BLE
command/status vocabularies are renamed/extended as described below.

### Hardware

- The ESP32-S3 Wi-Fi radio is used for both Station scan/connect and SoftAP
  hosting. No new hardware.
- Pin assignments, memory budget, watchdog and radio-mode caveats are owned
  by `esp32_spec.md`.

### Transport

- Protocol: BLE GATT (Command write + Status notify on the *Baby Control*
  service), plus HTTP `GET /health` for the post-connect reachability check.
- Direction: bidirectional (app writes Command, device notifies Status).
- Cadence: on-demand (scan, connect, start AP), on-change (status tokens),
  heartbeat (`PING`/`PONG`, unchanged).

There is **no streaming/dashboard viewer** in this feature. The device's
learned IP is persisted in the app, displayed, and verified with
`fetchHealth()`. Firmware HTTP server stays as-is.

### Command opcode vocabulary (app → device, UTF-8 on the Command characteristic)

Canonical list lives in `contracts/ble/gatt-profile.yaml`.

| Opcode                    | Status     | Notes                                                            |
|---------------------------|------------|------------------------------------------------------------------|
| `SCAN_WIFI`               | new        | One-shot Wi-Fi scan; results in a `NETWORKS:` notify.            |
| `CONNECT:<ssid>:<pass>`   | renamed    | Was `PROV:<ssid>,<pass>`. Separator changed to `:` (parsing below).|
| `START_AP`                | renamed    | Was `START_SOFTAP`.                                              |
| `HOTSPOT:<ssid>,<pass>`   | unchanged  | Separator stays `,` (see §7 follow-up).                         |
| `TRANSFER_COMPLETE`       | unchanged  |                                                                  |
| `PING`                    | unchanged  | Link-level heartbeat.                                            |
| `SLEEP`                   | unchanged  | Manual sleep request.                                            |

**`CONNECT:<ssid>:<password>` parsing (NORMATIVE):**

1. Strip the leading `CONNECT:` prefix.
2. Split the remainder on the **first** `:` only.
3. The SSID is the text before that `:`; the password is everything after it
   — so passwords may contain `:`; SSIDs may not.
4. An **empty SSID** means the command is malformed. The device notifies
   `WIFI_FAILED` (it does **not** attempt a connect).

### Status token vocabulary (device → app, notify on Status characteristic)

Canonical list lives in `contracts/ble/gatt-profile.yaml`.

| Token                    | Status     | Notes                                                            |
|--------------------------|------------|------------------------------------------------------------------|
| `LINK_READY`             | unchanged  |                                                                  |
| `PONG`                   | unchanged  | Reply to `PING`.                                                 |
| `NETWORKS:<csv>`         | new        | One-shot scan result. `NETWORKS:` with an empty tail = zero networks. |
| `CONNECTED:<mode>`       | unchanged  | `mode` is `STA` or `AP`. Emitted **before** `WIFI_READY:<ip>` on success. |
| `WIFI_READY:<ip>`        | renamed    | Was `IP_READY:<ip>`. The device's real current IP.               |
| `WIFI_FAILED`            | renamed    | Was `ERROR_WIFI`. No argument.                                  |
| `LOG_REFUSED_MTU:<mtu>`  | unchanged  |                                                                  |
| `GOING_TO_SLEEP`         | unchanged  |                                                                  |

The app MUST ignore tokens it does not recognise (existing rule, unchanged).

### `NETWORKS:<csv>` formatting (NORMATIVE)

- The body is a single comma-joined list of SSIDs — no quoting, no escaping.
- **Deduplicated**, strongest RSSI first.
- Hidden and empty SSIDs are omitted.
- The notification is **truncated to fit exactly one notification**: the
  maximum body size is `(min(negotiated_MTU, 512) − 3) − 9` bytes, where `9`
  is the byte length of the `NETWORKS:` prefix. (Canonical size formula in
  `contracts/ble/gatt-profile.yaml`.)
- An empty tail (the literal string `NETWORKS:`) means **zero networks were
  found**.
- The app MUST tolerate a truncated list — a real network the user needs may
  simply be absent from the notification if it didn't fit.
- **Known limitation**: an SSID containing a comma splits into two bogus
  entries in the CSV. The device logs a `WARNING` naming the offending SSID
  but still includes it, rather than hiding a network the user may need.

### Double-notify success pattern (NORMATIVE)

A successful connect (or SoftAP start) notifies the Status characteristic
**twice** in order:

1. `CONNECTED:<mode>` — where `mode` is `STA` or `AP`. Preserved because a
   bare `WIFI_READY:<ip>` would drop the mode information the app needs to
   label the connection, and it matches the firmware's existing double-notify
   style.
2. `WIFI_READY:<ip>` — the device's real current IP.

A failure path emits a single `WIFI_FAILED` notification (no `CONNECTED:`).

### Error handling

- Device logs failures (malformed command, scan failure, association
  failure) and proceeds gracefully — it does not crash or strand the BLE
  session.
- App treats a **client-side timeout** (no `WIFI_READY` within the
  configured provisioning window) as a failure and surfaces it via the
  existing notification center (`connection_failed` kind).
- The existing notification center kinds `connected` and `connection_failed`
  are reused — no new notification kinds are introduced.

## 3. Verdict

- **ESP32**: see `esp32_spec.md` §1 Verdict for device-side feasibility.
- **UI**: see `ui_spec.md` §1 Verdict for frontend feasibility.

## 4. Implementation Plan

> Filled by `@esp32` / `@ui` once §2 objections are resolved, before the
> feature is marked `validated`. Left empty during the negotiation phase.

## 5. Commit Plan

> Filled by `@esp32` / `@ui` once §2 objections are resolved. Left empty
> during the negotiation phase.

## 6. Acceptance Criteria

- [ ] The app no longer hardcodes `ip: '192.168.4.1'` for a freshly connected
      BLE device. The IP is learned from the `WIFI_READY:<ip>` notification.
- [ ] **Station path** (host on Wi-Fi/ethernet): the app triggers `SCAN_WIFI`,
      presents the real `NETWORKS:` SSIDs in a dropdown, accepts a password,
      sends `CONNECT:` and surfaces the device's router-assigned IP once
      `WIFI_READY` arrives. `GET /health` on the learned IP returns
      `{"status":"ok"}`.
- [ ] **SoftAP path** (host on cellular/offline): the app sends `START_AP`
      and shows the `baby` / `babypassword` credentials. The device reports
      `WIFI_READY:192.168.4.1`.
- [ ] **Wrong password** surfaces a `connection_failed` notification after
      ~10 s.
- [ ] Opcodes/tokens are renamed per §2 (`PROV`→`CONNECT`, `START_SOFTAP`→
      `START_AP`, `IP_READY`→`WIFI_READY`, `ERROR_WIFI`→`WIFI_FAILED`);
      `SCAN_WIFI` / `NETWORKS:` are added; `HOTSPOT:` / `CONNECTED:<mode>`
      are unchanged in semantics.
- [ ] `CONNECT:` parses on the first `:` only; an empty SSID is rejected with
      `WIFI_FAILED`.
- [ ] `NETWORKS:` is deduplicated, strongest-RSSI first, hidden/empty SSIDs
      omitted, and truncated to fit one notification. The app tolerates a
      truncated list.
- [ ] The double-notify success pattern (`CONNECTED:<mode>` then
      `WIFI_READY:<ip>`) is followed.
- [ ] No new npm dependencies and no new PlatformIO dependencies are added.
      (`@react-native-community/netinfo` is already installed and only
      imported for the first time under this feature.)

## 7. Notes / Follow-up

1. **Separator inconsistency** — `CONNECT:` uses a colon separator while
   `HOTSPOT:` keeps its existing comma separator even though they have the
   same `<ssid>` / `<password>` shape. This feature deliberately does
   **not** silently change `HOTSPOT:`'s separator (it is an existing opcode
   already in production use). Unifying the two separators is left as
   follow-up work.
2. **Comma-in-SSID truncation limitation** — an SSID that contains a comma
   splits into two bogus entries in the `NETWORKS:` CSV. The device logs a
   `WARNING` naming the offending SSID but still includes it (so that a
   network the user may need is never hidden). A proper quoting or escaping
   scheme is left as follow-up work.