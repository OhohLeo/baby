---
id: 2026-08-11-0946-f08b2ddd-exclusive-energy-modes
title: Exclusive Low/High energy modes (BLE ⇄ Wi-Fi switch)
status: validated   # under_review | objection_raised | agreed | validated | blocked
created: 2026-08-11
---

# Feature: Exclusive Low/High energy modes (BLE ⇄ Wi-Fi switch)

## 1. Summary

Replace the mixed BLE+Wi-Fi ("50/50") behavior with a simple, transparent
**two-mode model** the user picks explicitly in the app's Settings when a
device is selected:

- **Low energy** — the app talks to the device **only over BLE**: capture a
  photo and receive status notifications. Photos cannot be viewed in this
  mode; the app says so and points at the switch ("Switch to High energy to
  view photos").
- **High energy** — the app talks to the device **only over Wi-Fi (HTTP)**:
  capture a photo *and view it*. No BLE.

A device added directly over Wi-Fi (mDNS / manual host) is High energy from
the start. The mixed model — BLE kept up alongside Wi-Fi, per-action
transport choice, heuristic SoftAP→BLE handoff — is removed: it does not
work well (with a BLE central connected, TCP through the SoftAP is starved).

**No new wire concept.** Energy mode is an app-side label over the existing
`TRANSPORT:<kind>` / `current_transport` reporting and the existing switch
primitives (`SWITCH:<kind>`, `POST /transport`, `START_AP`) from the
`core-affinity-split` feature. This feature supersedes the *unimplemented
app half* of that feature (its transport-agnostic command-parity ambition)
with the hard mode split; the committed firmware switch machinery is reused
as-is.

## 2. Shared Contract (firmware ↔ app)

### Hardware
- Existing ESP32-S3 BLE and Wi-Fi radios; no new hardware.
- Long press on the device button forces the device back to Low energy
  (physical escape hatch when the app cannot reach it).

### Transport
- **Exclusivity invariant (normative):** exactly one radio stack is up at a
  time. While any Wi-Fi transport is active, BLE is fully torn down (no
  central can connect). While BLE is active, the HTTP surface is down.
  A short overlap is allowed only while a switch is establishing the new link.
- Mode ⇄ transport mapping: Low ⇔ `ble` (or transient `idle`);
  High ⇔ `wifi_sta` / `wifi_ap` / `wifi_hotspot`.
- Switch entry points (existing wire forms, unchanged): Low→High over BLE
  (`SWITCH:wifi` for STA, `START_AP` for the device hotspot); High→Low over
  HTTP (`POST /transport {"transport":"ble"}`).
- Platform reach: the Android app prefers the device hotspot (SoftAP) for
  High energy and offers home-Wi-Fi (STA) as fallback choice when the
  hotspot path fails; the web app offers STA only (a browser cannot join a
  SoftAP).

### Data Schema
- Unchanged: `TRANSPORT:<kind>`, `SWITCHING:<kind>`, `SWITCH_FAILED:<kind>`
  BLE status tokens; `POST /transport` request/response; `POST /capture`;
  `GET /photos/{id}`; `GET /status`. All already in
  `/contracts/ble/gatt-profile.yaml` and `/contracts/http/openapi.yaml`.

### Behavior
- Settings shows an **Energy mode** control (Low / High) when a device is
  selected; it reflects the device's actual state and shows a clear
  in-progress state while a switch is running.
- A failed switch never strands the user: the app surfaces the failure and
  offers the choices (retry hotspot / use home Wi-Fi on Android); the device
  reverts to its prior transport per the existing switch contract.
- If the device leaves High energy on its own (hotspot idle timeout), it
  returns to BLE advertising; the app reflects this and offers to switch
  back.
- In Low energy the photo screen captures over BLE and tells the user that
  viewing needs High energy. In High energy capture and preview both work
  over HTTP.
- Wi-Fi provisioning ("Set up Wi-Fi") switches the device to High energy on
  success, and the copy says so.

## 3. Verdict
- **ESP32**: Feasible — reuses committed switch machinery; see `esp32_spec.md`.
- **UI**: Feasible — see `ui_spec.md`.
- **Shared contract**: no wire change; validated by HITL (user approved the
  implementation plan 2026-08-11, incl. Android SoftAP-priority + STA
  fallback, web STA-only, minimal firmware scope).

## 4. Acceptance Criteria
- [ ] Settings shows the Energy mode control when a device is selected; Low
      and High reflect and drive the device's actual transport.
- [ ] Low energy: photo capture and status notifications work over BLE only;
      the photo screen explains that viewing needs High energy.
- [ ] High energy: capture works and the captured photo is viewable, over
      HTTP only; no BLE central is connected.
- [ ] A device added directly over Wi-Fi starts in High energy; its Low
      option explains why it is unavailable.
- [ ] Android: High energy uses the device hotspot first; on failure the
      user is offered retry-hotspot or home-Wi-Fi. Web: High energy offers
      home-Wi-Fi only.
- [ ] While any Wi-Fi transport is active, BLE is fully torn down; while BLE
      is active, HTTP is unreachable (exclusivity invariant).
- [ ] A failed or interrupted switch is surfaced in the app (no silent mode
      change, no stuck in-progress state) and the device reverts per the
      existing switch contract.
- [ ] Device hotspot idle timeout returns the device to BLE advertising and
      the app reflects it.
- [ ] Long press forces the device back to Low energy even when Wi-Fi is
      active.
- [ ] Contracts lint clean: `yarn workspace iot-contracts run validate-all`.

## 5. Open Questions
- None blocking. Accepted trade-offs recorded in the specs: Low does not
  persist across a reboot when home-Wi-Fi credentials are stored (boot
  rejoin wins and the app reconciles); Wi-Fi-added devices cannot switch to
  Low (no BLE identity in the app).
