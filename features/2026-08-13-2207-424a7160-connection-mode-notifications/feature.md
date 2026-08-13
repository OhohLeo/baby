---
id: 2026-08-13-2207-424a7160-connection-mode-notifications
title: Connection modes (none / Bluetooth / direct / network) + rail notification & log surfaces
status: validated   # under_review | objection_raised | agreed | validated | blocked
created: 2026-08-13
---

# Feature: Connection modes + rail notification & log surfaces

## 1. Summary

Two user-facing changes that share one release.

**A. Connection modes replace energy modes.** The Settings control that today offers
*Low energy* / *High energy* becomes a four-way **connection mode** picker naming what
actually happens to the link:

- **No connection** — the device is put into deep sleep. The app asks for this over
  whichever link is currently live, so it works from Bluetooth *and* from Wi-Fi.
- **Bluetooth** — the app talks to the device over Bluetooth only (capture and status).
- **Direct connection** — the phone joins the device's own hotspot. Capture and photo
  viewing both work; only reachable on platforms that can join a hotspot in-app.
- **Rejoin network** — the device joins the household Wi-Fi and is reachable normally.
  Capture and photo viewing both work; available on every platform.

This supersedes the *Low / High* naming from the `exclusive-energy-modes` feature. The
two-mode model was accurate about power and vague about connectivity: it never told the
user which of the two Wi-Fi paths the app was about to take, and it chose between them
silently based on the platform. It also had no way to say "stop talking to the device",
even though the device has supported an explicit sleep request since
`ble-heartbeat-deep-sleep-status`.

**B. Global surfaces move into the navigation rail.** The notification bell, which
floats over the content area today, joins the language and theme controls in the left
rail. Its panel is restyled to read like the Settings screen rather than a separate
floating menu. Below it, a **log feed** appears whenever log streaming is enabled,
showing how many log lines have arrived since it was last opened and letting the user
export what has been collected.

## 2. Shared Contract (firmware ↔ app)

### Hardware
- Existing ESP32-S3 Bluetooth and Wi-Fi radios; no new hardware.
- The physical long-press escape hatch that forces the device back to Bluetooth is
  unchanged.
- The wake source that brings the device back out of deep sleep is unchanged.

### Transport
- **No new wire concept for the four modes.** Each mode is an app-side name for a state
  the device already reports and already knows how to enter. The exclusivity invariant
  from `exclusive-energy-modes` is unchanged: exactly one radio stack is up at a time.
- **Sleep gains HTTP parity.** The device already accepts an explicit sleep request over
  Bluetooth and announces the transition before the link drops. The same request must
  now be accepted over HTTP, so a user connected over Wi-Fi can put the device to sleep
  without first moving it back to Bluetooth. The HTTP form is **already specified** in
  `/contracts/http/openapi.yaml` (`POST /sleep`) and is unimplemented on the device —
  this feature builds it. **No contract change is required for sleep.**
- The device acknowledges the HTTP sleep request *before* tearing its radios down, so
  the app learns the request was accepted. The connection closing immediately afterwards
  is the expected, successful outcome — not an error.
- Log lines continue to reach the app over the existing Bluetooth log stream. There is no
  log path over Wi-Fi; that stays out of scope (see §5).

### Data Schema
- Device→app log lines are **bunyan-shaped JSON**, one complete line per notification, as
  already described in `/contracts/ble/gatt-profile.yaml`. The app now parses them
  instead of displaying them raw, so the declared shape must match what the device
  actually emits — `/contracts/http/openapi.yaml` currently forbids fields the firmware
  does send, and is corrected by this feature.
- The timestamp a log line carries is **device uptime**, not a wall-clock time. The app
  must present it as such.
- Everything else is unchanged: the transport status tokens, the sleep announcement, the
  capture and photo endpoints, and the transport-switch request/response.

### Behavior
- Settings shows the connection-mode control when a device is selected. It reflects the
  device's real state and shows a clear in-progress state while a change is running.
- Choosing **No connection** puts the device into deep sleep from whichever link is live,
  and the app presents the device as sleeping. The existing sleeping presentation
  (icon plus a persistent notification entry) is reused.
- **Direct connection** is offered only where the app can join the device's hotspot
  itself; elsewhere it is visibly unavailable with a reason, and **Rejoin network** is
  the Wi-Fi option. The app must never silently substitute one for the other.
- The two Wi-Fi modes **cannot be reached from one another** — asking the device to change
  its Wi-Fi arrangement requires the Bluetooth link, which is down whenever Wi-Fi is up.
  While either Wi-Fi mode is active the app therefore offers only *no connection*,
  *Bluetooth*, and the mode currently in use; the other Wi-Fi option is not shown, and the
  app explains that reaching it means going through Bluetooth first.
- A failed mode change is never silent: the app surfaces it and offers the way forward,
  and the device reverts per the existing switch contract.
- Devices added over Wi-Fi still cannot move to Bluetooth, and the control explains why.
- The notification bell lives in the navigation rail. Its panel uses the Settings visual
  language and stays a popover.
- Log streaming is enabled and disabled **only** from Settings. While it is enabled, a
  log entry appears in the rail below the bell, showing a count of lines received since
  it was last opened. Opening it clears the count.
- The app retains a bounded, most-recent window of log lines — older lines are discarded
  as new ones arrive — and the collected lines can be exported from the top of the log
  panel. Collected lines are not expected to survive an app restart.

## 3. Verdict
- **ESP32**: Feasible — one new HTTP route reusing the existing sleep sequence and the
  existing deferred-shutdown seam; see `esp32_spec.md`.
- **UI**: Feasible — the sleep command and both Wi-Fi paths already exist; see
  `ui_spec.md`. One constraint recorded there (§4.3): the two Wi-Fi modes cannot be
  reached from one another, so the unreachable one is hidden rather than offered.
- **Shared contract**: no wire change for sleep (the endpoint is already specified and
  merely unimplemented). One corrective contract change to the declared log-line shape.

## 4. Acceptance Criteria
- [ ] Settings shows a four-way connection-mode control when a device is selected, and
      each mode reflects and drives the device's actual state.
- [ ] **No connection** puts the device into deep sleep from a Bluetooth link, and the
      app presents the device as sleeping.
- [ ] **No connection** puts the device into deep sleep from a Wi-Fi link, without first
      returning to Bluetooth, and the device acknowledges before it goes down.
- [ ] **Direct connection** joins the device hotspot and photo viewing works; on
      platforms that cannot join a hotspot in-app it is unavailable with a stated reason.
- [ ] **Rejoin network** puts the device on the household Wi-Fi and photo viewing works.
- [ ] **Bluetooth** still captures and reports status over Bluetooth only, and stays
      unavailable for devices added over Wi-Fi, with the reason shown.
- [ ] While either Wi-Fi mode is active, the other Wi-Fi mode is not offered, and the app
      states that reaching it means going through Bluetooth first.
- [ ] A failed or interrupted mode change is surfaced, with a way forward, and the device
      reverts per the existing switch contract.
- [ ] The notification bell is in the navigation rail directly above the language
      control, and its panel opens beside the rail using the Settings visual language.
- [ ] Log streaming is enabled only from Settings; while enabled, the rail shows a log
      entry below the bell with a count of lines received since it was last opened, which
      clears on open.
- [ ] The log window is bounded to the most recent lines, discarding oldest first, and
      the collected lines can be exported from the log panel on web and on Android.
- [ ] Contracts lint clean: `yarn workspace iot-contracts run validate-all`.

## 5. Open Questions
- **No log path over Wi-Fi.** The pull-style HTTP log endpoint is specified in
  `/contracts/http/openapi.yaml` but implemented nowhere, and the Settings log section is
  gated on a Bluetooth pairing. The log feed is therefore Bluetooth-only in this feature.
  Accepted; a follow-up can implement the HTTP endpoint on both sides.
- **No Wi-Fi ⇄ Wi-Fi transition.** Moving directly between the device hotspot and the
  household network is not implemented and cannot be with the current primitives — the
  request would have to travel over a Bluetooth link that is torn down by definition
  whenever Wi-Fi is up. Resolved by not offering it (see the Behavior rule above and
  `ui_spec.md` §4.3) rather than by adding a wire concept. A follow-up could give the
  device an HTTP way to re-arrange its own Wi-Fi, which would remove the restriction.
- **End-to-end coverage is web-only for this feature.** No phone is available, so the
  Playwright suite carries every transition the web app can perform
  (`no connection ⇄ Bluetooth ⇄ rejoin network`). *Direct connection* is unreachable in a
  browser by construction, so its journeys remain hardware-only and are documented rather
  than run. The Android flows are kept in step with the renamed copy but are not the gate.
- Exact mode labels, the bounded log-window size, and the export file shape are app-side
  decisions and live in `ui_spec.md`.
- Whether the explicit sleep request should bypass the device's own "stay awake while a
  hotspot is up" rule is an `esp32_spec.md` decision.
