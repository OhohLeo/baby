---
id: 2026-07-20-0005-c206a6b0-ble-long-press-advertising
title: Long-press photo button opens time-boxed BLE advertising window
status: validated   # under_review | objection_raised | agreed | validated | blocked
created: 2026-07-20
---

# Feature: Long-press photo button opens time-boxed BLE advertising window

## 1. Summary

When the device is in deep sleep and the photo button is held for the long-press
threshold (2000 ms), instead of capturing a photo the device wakes and enters a
time-boxed BLE advertising window of 2 minutes during which the app may connect
to provision/command the device. After the window closes (or as soon as the app
finishes via `TRANSFER_COMPLETE`), the device returns to deep sleep.

A short press (release below the long-press threshold) keeps the existing
behavior: capture a photo on wake, then enter the normal connectivity mode.

This is Phase 1 of a single-button UX roadmap and is intentionally firmware-only:
it adds no new BLE characteristics, no new payloads, and no UI work. The richer
matrix (LEDs, sounds, screen, battery monitoring, photo-notify, edge cases with
BLE-active/connected states) is deferred to later features pending the relevant
hardware/wiring and a contract change.

## 2. Shared Contract (firmware ↔ app)

### Hardware
- Single push-button used as both photo trigger and connectivity-mode trigger.
- No other hardware is touched in Phase 1 (no LEDs, no sound, no display, no
  battery ADC).

### Transport
- Protocol: BLE GATT (unchanged).
- Direction: bidirectional (unchanged).
- Cadence / trigger: device→app advertising on long-press wake; app→device
  commands during the advertising window.
- No new GATT characteristics, no new payloads, no changes to
  `/contracts/ble/gatt-profile.yaml`. The advertising window is purely a
  device-side lifecycle behavior; the on-wire contract stays identical to what
  the app already implements.

### Data Schema
- Unchanged. The `Command` (write) and `Status` (notify) characteristics on the
  Baby Control service continue to carry the existing well-known payloads
  (`LINK_READY`, `PONG`, `CONNECTED:<mode>`, `ERROR_WIFI`, `IP_READY:<ip>`, and
  the `PROV`/`START_SOFTAP`/`HOTSPOT`/`TRANSFER_COMPLETE`/`UNKNOWN` command
  set).
- No photo metadata is emitted on long-press wake (photo capture is skipped).

### Behavior

**Wake-on-button states (replaces the current single-path wake):**

1. **Cold boot** (not a button wake): unchanged. Device initializes BLE/Wi-Fi
   and stays in normal connectivity mode until idle timeout or `TRANSFER_COMPLETE`.
2. **Short-press wake** (button released below the long-press threshold):
   unchanged. Device captures a photo, releases the button, then enters normal
   connectivity mode until idle timeout or `TRANSFER_COMPLETE`.
3. **Long-press wake** (button held at or past the long-press threshold):
   - Skip photo capture.
   - Wait for the button to be released (required so the deep-sleep wake source
     does not re-fire immediately).
   - Enter a BLE advertising window with a hard time budget measured from the
     threshold-crossing instant (not from button release).
   - During the window, the BLE stack and HTTP/Wi-Fi components initialized at
     boot continue to run unchanged; advertising is already started at boot as
     today and is not restarted.

**Activity promotion (long-press window → full connectivity):**
- If the app connects and issues any non-`PING`/non-`PONG` command during the
  advertising window (`PROV`, `START_SOFTAP`, `HOTSPOT`, `TRANSFER_COMPLETE`,
  or `UNKNOWN`), the device promotes to normal connectivity mode for the
  remainder of that session: it stops using the 2-minute window budget and falls
  back to the existing connectivity idle timeout.
- `PING`/`PONG` do not promote — they are link-level heartbeats, not app-level
  activity.

**Sleep entry during the long-press window (any of):**
- The 2-minute window elapses with no app-level activity → the device enters
  deep sleep and re-arms the button wake source.
- The app sends `TRANSFER_COMPLETE` → the existing teardown path runs (Wi-Fi
  stop, BLE deinit, re-arm wake source, deep sleep). No new teardown logic.
- A wake/teardown failure logs the error and falls back to deep sleep anyway
  (best-effort sleep, never hangs awake).

**Error handling requirements:**
- Button release detection must be robust to bounce and to the button being
  held indefinitely (the device must not hang if the user keeps the button
  pressed past the threshold).
- All sleep-entry paths must re-arm the button wake source; a path that does
  not re-arm it is a bug.
- A failure in any non-critical subsystem (camera, storage, mDNS, HTTP) during
  the long-press window must not prevent the 2-minute window from closing and
  the device from sleeping; it is logged and ignored for the purposes of sleep.

## 3. Verdict
- **ESP32**: Feasible — see `esp32_spec.md` for the timing/integration validation.
  The long-press threshold and 2-minute window are coarse timings compatible
  with the existing poll-based button handling and the BLE/Wi-Fi stack. No ISR
  is required.
- **UI**: N/A — no app change. See `ui_spec.md` for the (trivial) confirmation
  that the existing contract continues to satisfy the app.

## 4. Acceptance Criteria
- [ ] On cold boot, behavior is unchanged: device enters normal connectivity
      mode and deep-sleeps after the existing idle timeout or on
      `TRANSFER_COMPLETE`.
- [ ] On short-press wake (release below the long-press threshold), behavior is
      unchanged: device captures a photo, then enters normal connectivity mode.
- [ ] On long-press wake (button held at or past the threshold), the device
      skips photo capture, waits for release, and enters a BLE advertising
      window of 2 minutes measured from the threshold-crossing instant.
- [ ] During the long-press window, any non-`PING`/non-`PONG` app command
      promotes the device to normal connectivity idle timeout for the rest of
      the session.
- [ ] `TRANSFER_COMPLETE` during the long-press window triggers the existing
      teardown path and deep sleep, as today.
- [ ] The 2-minute window elapsing with no app-level activity causes the device
      to deep-sleep and re-arm the wake source.
- [ ] Button bounce and release-detection are robust: releasing exactly at the
      threshold, releasing well past the threshold, and holding indefinitely
      all produce one well-defined outcome and the device never hangs or loops.
- [ ] No new BLE characteristics or payloads are introduced. The
      `/contracts/ble/gatt-profile.yaml` file is unchanged.
- [ ] The Wi-Fi idle timeout for non-long-press sessions stays at its current
      value (no regression).
- [ ] Existing unit and E2E tests remain green; new tests cover the three wake
      paths, the activity-promotion, and the release-detection edge cases.

## 5. Open Questions
- The exact long-press threshold value (2000 ms) and the advertising window
  length (2 minutes) are device-side constants. They live in `esp32_spec.md`,
  not here. If future tuning is needed, the constants are centralized in one
  place under the `cfg::` namespace.
- A future phase will add LEDs, sounds, screen, battery monitoring, and
  connected-mode edge cases once the hardware and a contract change are in
  place. Those are explicitly out of scope here.
- Whether the Wokwi simulator path should receive the long-press behavior in a
  later phase, or remain divergent, is a `esp32_spec.md` decision.