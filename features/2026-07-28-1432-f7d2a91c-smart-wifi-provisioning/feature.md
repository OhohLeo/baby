---
id: 2026-07-28-1432-f7d2a91c-smart-wifi-provisioning
title: Smart Wi-Fi configuration over BLE (scan / connect / SoftAP / transport status)
status: validated
created: 2026-07-28
---

# Feature: Smart Wi-Fi configuration over BLE (scan / connect / SoftAP / transport status)

## 1. Summary

The device is provisioned onto Wi-Fi over BLE today, but the app has no way to
*discover* which networks the device can see, never sends the existing
provisioning commands, silently drops the firmware's IP/error notifications,
and hardcodes the device IP. This feature closes those gaps end-to-end:

- The app **defaults to Station provisioning**: a device-side `SCAN_WIFI` over
  BLE, SSID picker, password, then `CONNECT:`. SoftAP (`START_AP`) is an
  **opt-in fallback** CTA (“Use device hotspot”), not auto-started from host
  NetInfo.
- The app learns the device's real IP from a BLE notification, then validates
  **host reachability** with `GET /health` before painting Wi-Fi connected /
  showing the IP. An unreachable SoftAP `192.168.4.1` must not look connected.
- On `WIFI_FAILED` / health failure / timeout the app clears provisioned state
  and auto-triggers another `SCAN_WIFI` so the user can pick a network again.
- Opcodes and status tokens already in use are **renamed** to a clearer
  vocabulary; two new tokens (`SCAN_WIFI` / `NETWORKS:`) extend the protocol.

### v2 extension — device transport status & provisioning strategy

Two follow-up gaps were found after the v1 implementation:

1. The app could not tell, **before** issuing a provisioning command, whether
   the device was already on a network (Wi-Fi STA / AP / hotspot / idle), so
   it could not decide whether to surface a "Set up Wi-Fi" affordance from the
   main Settings screen vs. assume already-provisioned. v1 gated the
   provisioning flow on the **host phone's** NetInfo state, not on the device's
   own transport.
2. The device had no policy for "what to do if the previously-saved network is
   no longer reachable": v1 just fell back to BLE advertising and waited. The
   user wants the device to **prefer rejoining** the saved network and
   **fall back** to scanning when that fails.

This v2 extension adds:

- A new BLE **query opcode** `STATUS` (app → device, non-mutating) and a new
  **status token** `TRANSPORT:<kind>` (device → app) so the app can ask the
  device "what is your current network transport?" on demand. `<kind>` is one
  of `wifi_sta`, `wifi_ap`, `wifi_hotspot`, `idle`. The `ethernet` value is
  **reserved** (no on-module PHY is wired on the ESP32-WROOM-32 today; see
  Hardware §2).
- A new **NVS-backed device-side policy** `provisioning_strategy` with values
  `rejoin_first` (default) or `scan_first`. On boot:
  - `rejoin_first` (default): attempt `autoReconnect()` from stored
    credentials; on success follow the existing path (`CONNECTED:STA` +
    `WIFI_READY:<ip>`). On **failure**, the device auto-triggers a `SCAN_WIFI`
    and sends a `NETWORKS:<csv>` notify so the app can prompt the user with
    nearby SSIDs instead of just sitting idle on BLE advertising.
  - `scan_first`: send `SCAN_WIFI` immediately on boot (useful for first-run
    or a deliberately transient deployment).
- The HTTP `GET /status` schema is extended with `current_transport` (mirrors
  `TRANSPORT:`) and `provisioning_strategy` fields, so once the device has an
  IP the app can read the same state over HTTP (and `fetchStatus` is finally
  wired, it has zero call sites today).

User-visible behaviour:
- **Default (Station)**: the app auto-sends a Wi-Fi scan over BLE, shows the
  returned SSIDs in a dropdown, collects the password, and connects. The
  device's router-assigned IP is surfaced only after a healthy `GET /health`
  from the host.
- **SoftAP fallback**: the user taps “Use device hotspot”; the app sends
  `START_AP` and shows `baby` / `babypassword`. `192.168.4.1` is only
  reachable after the host joins that SSID — ping from another LAN fails by
  design. Wi-Fi connected UI requires host `GET /health` success.
- A wrong password / unreachable SoftAP surfaces `connection_failed`, clears
  any false connected state, and auto-rescans for networks.

v1 left the HTTP server unchanged. **v2** extends `GET /status` additively
and adds `PUT /prefs` so the app can read/write `provisioning_strategy` once
the device has an IP (BLE `GET_PREF` / `SET_PREF` cover the pre-join path).

## 2. Shared Contract (firmware ↔ app)

The canonical contract is `contracts/ble/gatt-profile.yaml` (BLE GATT) and
`contracts/http/openapi.yaml` (HTTP). v1 renamed/extended the BLE command and
status vocabularies; v2 adds the `STATUS` / `TRANSPORT:` / `GET_PREF` /
`SET_PREF` / `PREF:` tokens and the HTTP schema extension below.

### Hardware

- The ESP32-S3 Wi-Fi radio is used for both Station scan/connect and SoftAP
  hosting. No new hardware.
- **No wired Ethernet PHY is present** on the ESP32-WROOM-32 module scope for
  this project; there are zero `esp_eth` / `ETH_` / `eth_` references in the
  firmware tree. The `ethernet` value in `TRANSPORT:<kind>` and in the HTTP
  `current_transport` enum is therefore **reserved** for a possible future
  external PHY / USB-CDC-ECM. v2 firmware MUST NOT emit `ethernet`.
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
`fetchHealth()`. Firmware HTTP server stays as-is, **except** that the
`GET /status` response schema is extended in v2 with `current_transport` and
`provisioning_strategy` fields (see §2.1 HTTP extension below).

### HTTP schema extension (v2)

`GET /status` (`contracts/http/openapi.yaml`) is extended — **additively**, so
existing clients continue to work:

- `current_transport` (string, enum `wifi_sta | wifi_ap | wifi_hotspot |
  idle | ethernet_reserved`): the device's current transport, mirroring the
  `TRANSPORT:<kind>` BLE token. (`ethernet_reserved` is never produced by v2
  firmware.)
- `provisioning_strategy` (string, enum `rejoin_first | scan_first`): the
  persisted NVS policy; readable and (under a new `PUT /prefs` endpoint)
  writable over HTTP once the device has an IP. Until the device has an IP,
  the app reads/writes the policy over BLE via `GET_PREF` / `SET_PREF`.

This makes `fetchStatus` (`ui/src/services/http.ts:19`, currently unused)
finally useful.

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
| `STATUS`                  | new (v2)   | Non-mutating query. Device replies once with `TRANSPORT:<kind>`. |
| `GET_PREF`                | new (v2)   | Read `provisioning_strategy`. Device replies `PREF:<value>`.     |
| `SET_PREF:<value>`        | new (v2)   | Write `provisioning_strategy`. Device echoes `PREF:<value>`.      |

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
| `TRANSPORT:<kind>`       | new (v2)   | Reply to `STATUS`. `<kind>` ∈ `wifi_sta`, `wifi_ap`, `wifi_hotspot`, `idle`. `ethernet` is **reserved** for future (no PHY today). Non-mutating. |
| `PREF:<value>`           | new (v2)   | Reply to `GET_PREF` / echo for `SET_PREF`. `value` ∈ `rejoin_first`, `scan_first`. |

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

### `STATUS` query & `TRANSPORT:<kind>` reply (NORMATIVE, v2)

- App writes the `STATUS` opcode on the Command characteristic. The device
  **MUST NOT** change `currentMode`, tear down an active link, or otherwise
  mutate state in response — the handler is a read-only snapshot.
- The device replies with a single `TRANSPORT:<kind>` notify on the Status
  characteristic, where `<kind>` is the device's current transport:
  | `<kind>`       | Meaning                                                                     |
  |----------------|-----------------------------------------------------------------------------|
  | `wifi_sta`     | `WifiMode::STA` (currently associated as a station with router-assigned IP).|
  | `wifi_ap`      | `WifiMode::AP` (SoftAP active, `192.168.4.1`).                             |
  | `wifi_hotspot` | `WifiMode::HOTSPOT` (long-running hotspot, if distinct from AP).            |
  | `idle`         | `WifiMode::IDLE` (no Wi-Fi interface up; BLE-only).                         |
  | `ethernet`     | **Reserved.** Not emitted in v2 — no wired PHY on the module.               |
- `TRANSPORT:` reuses the same Status characteristic as the other tokens; **no
  new characteristic / service is added** (follows the v1 precedent).
- Reusing `CONNECTED:<mode>` for the query reply is explicitly **forbidden**:
  `CONNECTED:` remains a *reactive* success indicator after a connect/SoftAP
  action; the query answer is a separate `TRANSPORT:` token.

### Provisioning strategy policy (NORMATIVE, v2)

- Device-side NVS key `provisioning_strategy` with values:
  | Value          | Boot behaviour                                                                                  |
  |----------------|------------------------------------------------------------------------------------------------|
  | `rejoin_first` | **Default.** `autoReconnect()` from stored creds. On success → existing path (`CONNECTED:STA` + `WIFI_READY:<ip>`). On **failure**, the device auto-triggers `SCAN_WIFI` and sends `NETWORKS:<csv>` so the app can surface nearby SSIDs to the user. |
  | `scan_first`   | Send `SCAN_WIFI` immediately on boot and emit `NETWORKS:<csv>`. `autoReconnect()` is not attempted. |
- Setting the preference: app writes `SET_PREF:<value>` (only the two
  canonical values above). Device persists to NVS and echoes `PREF:<value>`
  once stored. An **unknown value** is rejected silently (the device sends no
  `PREF:` echo; the app treats the absence of an echo within a short window as
  a set failure).
- Reading the preference: app writes `GET_PREF`; device replies with
  `PREF:<value>` (the persisted value, or `rejoin_first` if unset).
- The non-secret nature of the value means this opcode is safe to send on the
  unencrypted BLE link (no credentials are exchanged).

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
- [ ] **Station path (default)**: the app triggers `SCAN_WIFI`, presents the
      real `NETWORKS:` SSIDs in a dropdown, accepts a password, sends
      `CONNECT:` and surfaces the device's router-assigned IP only after
      `WIFI_READY` **and** host `GET /health` returns `{"status":"ok"}`.
- [ ] **SoftAP path (opt-in CTA)**: the user taps “Use device hotspot”; the
      app sends `START_AP` and shows `baby` / `babypassword`. Wi-Fi connected
      UI / IP display requires host `GET /health` success (unreachable SoftAP
      must not paint connected).
- [ ] **Wrong password / health failure**: `connection_failed` notification;
      clears `ip` / `wifiState`; auto-triggers `SCAN_WIFI` for a fresh list.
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
- [ ] **v2 — Settings inline WifiSetup**: a BLE-connected device with
      `currentTransport === 'idle'` (or unset + `wifiState !== 'connected'`)
      shows WifiSetup on Settings with `wifi.setUp` / `wifi.setUpHint`.
- [ ] **v2 — STATUS → TRANSPORT:**: writing `STATUS` returns
      `TRANSPORT:<kind>` without mutating `currentMode`.
- [ ] **v2 — provisioning_strategy**: default `rejoin_first`; boot fail
      triggers auto-scan + `NETWORKS:`; `scan_first` skips reconnect.
      `GET_PREF` / `SET_PREF` / `PUT /prefs` round-trip the value.
- [ ] **v2 — HTTP**: `GET /status` includes `current_transport` and
      `provisioning_strategy`; `fetchStatus` is wired after IP is known.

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