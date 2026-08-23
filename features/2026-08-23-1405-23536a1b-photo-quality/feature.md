---
id: 2026-08-23-1405-23536a1b-photo-quality
title: Photo quality — correct colour and exposure on every capture
status: validated   # under_review | objection_raised | agreed | validated | blocked
created: 2026-08-23
---

# Feature: Photo quality — correct colour and exposure on every capture

## 1. Summary

Photos come out worse than the camera is capable of: too dark indoors, with a
colour cast, and — under artificial light — crossed by horizontal bands that
move from shot to shot. The pictures are recognisable, but they do not look
like what the person taking them was seeing.

The cause is not the lens and not the amount of detail. The camera needs a
short moment of looking at a scene before it settles on the right exposure and
the right colour balance for it. Today the device asks for a picture the
instant the camera is switched on, so **every photo is taken before the camera
has settled** — not just the first one after waking up. On top of that the
camera is left on settings that suit neither the room the device is used in nor
the sensor that is fitted.

This feature makes the device wait for the camera to settle before keeping a
picture, corrects the settings the camera starts from, and gives the person
using it a small number of controls for the things only they can know.

Two principles bound the work:

- **The camera's own automatic exposure and colour balance are better than any
  fixed setting we could ship.** This feature helps them do their job; it does
  not replace them.
- **Very few controls.** Only settings whose right value genuinely depends on
  where the device is or how it is mounted are exposed. Everything else is
  decided once, in the device, and never surfaced.

### The settling wait must not make taking a photo feel slower

The device already spends time waking up, preparing storage and bringing up its
connection before a picture is requested. The camera settles during that time,
so in the normal case the wait costs nothing that the user can perceive. The
device only waits at the moment of capture for however much settling time is
still outstanding, and stops waiting as soon as the camera has visibly settled
rather than always waiting a fixed amount.

### User-visible controls

Four controls, all described in terms of the result they produce, not in terms
of the camera:

- **Indoor light frequency** — mains electricity flickers, at a rate that
  differs by country, and that flicker is what produces the horizontal bands.
  The person knows which country they are in; the device cannot reliably work
  it out. Offered as the two common values plus "detect automatically".
- **Brighter / darker** — a small, symmetric nudge either side of what the
  camera chose, for people who consistently want their photos a little lighter
  or darker. It biases the camera's automatic exposure; it does not switch it
  off.
- **Low light** — lets the camera work harder in a dim room, accepting more
  grain in exchange for a brighter picture. Can be left to the device to decide.
- **Orientation** — mirrors or flips the picture to match how the device is
  physically mounted.

Anything else the camera can be told is decided by the device, per fitted
sensor, and is not a user-facing setting.

## 2. Shared Contract (firmware ↔ app)

### Hardware

- The existing camera module and the existing lens. No new hardware, no new
  wiring, no new component on the board.
- Different camera sensors may be fitted to different units. The controls above
  mean the same thing to the user on every one of them; where a sensor cannot
  do something, the device does the closest equivalent rather than exposing the
  difference.

### Transport

- Protocol: BLE GATT **and** HTTP. Both are required, not one or the other —
  the device keeps only one of the two radios up at a time, so a control
  offered on only one radio would be unreachable half the time.
- Direction: bidirectional (app reads the current settings; app changes them).
- Cadence / trigger: on-demand, when the user opens the camera controls or
  changes one.

### Data Schema

- The device exposes a single group of **camera settings** holding exactly the
  four user-visible controls above.
- Each control is a small, closed set of named choices, or a small symmetric
  numeric range around a neutral middle. No raw camera values appear anywhere
  in the exchange.
- Reading returns the settings currently in force, together with a few
  read-only facts about the fitted camera for display purposes.
- Writing accepts the same group, applies it, and returns what is now in force,
  so the app never has to guess whether a change took.
- A value outside the allowed choices is rejected, and the settings in force
  are left unchanged.
- Settings survive a power cycle and deep sleep.

### Behavior

- **Every kept photo is taken after the camera has settled**, whether the
  device just woke up or has been awake for a while.
- **Changing a setting takes effect on the next photo**, not on one already
  being taken. A change also restarts the settling wait, because the camera
  needs a moment to act on it.
- The device ships with defaults that are correct for the region it is sold in
  and for the sensor fitted, so a user who never opens the controls still gets
  a better photo than today.
- If a control cannot be honoured by the fitted sensor, the device applies the
  nearest thing it can and reports the setting as accepted — the user must
  never be shown a control that silently does nothing.
- Existing behaviour is unchanged: how a capture is triggered, what is
  archived, the file naming, the photo identifier, and the fast preview.

## 3. Verdict
- **ESP32**: Feasible — see `esp32_spec.md` (`status: agreed`, `objection_count: 0`).
- **UI**: Feasible — see `ui_spec.md` (`status: agreed`, `objection_count: 0`).

## 4. Acceptance Criteria
- [ ] A photo taken immediately after the device wakes has the same exposure
      and colour balance as one taken after the device has been awake a while.
- [ ] Under artificial light, horizontal banding is absent once the indoor
      light frequency is set correctly, and present when it is set wrongly
      (the control demonstrably does something).
- [ ] Indoor photos are no longer noticeably darker than the scene.
- [ ] Time from pressing the shutter to the photo being stored does not
      regress noticeably in the normal case.
- [ ] The four controls are readable and writable over both BLE and HTTP, with
      matching meaning on both.
- [ ] Settings persist across a power cycle and across deep sleep.
- [ ] An out-of-range value is rejected and leaves the settings in force
      unchanged.
- [ ] The same four controls behave equivalently on every supported sensor.
- [ ] Capture triggering, archived photos, file naming, photo identifiers and
      the fast preview are unchanged.
- [ ] Contracts lint clean: `yarn workspace iot-contracts run validate-all`.

## 5. Open Questions
- Whether fixed white-balance presets (sunny / cloudy / indoor) should be
  offered as a fifth control. Currently **not** offered: they replace a
  measurement the camera makes well with a guess. Revisit only if a specific
  unit is found whose automatic colour balance is demonstrably broken.
