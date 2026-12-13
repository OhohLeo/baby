---
id: 2026-12-13-1137-cfb2f3e2-rtc-photo-time
title: Dated photos — the camera keeps the phone's time and stamps every capture
status: validated   # under_review | objection_raised | agreed | validated | blocked
created: 2026-12-13
---

# Feature: Dated photos — the camera keeps the phone's time and stamps every capture

## 1. Summary

Photos taken by the camera carry no date today: the device has no notion of wall-clock time,
so the app falls back to the moment it first learned of a photo, which can be hours or days
after the shutter was pressed.

The POC board carries a battery-backed real-time clock. This feature makes the camera **know
what time it is** and **stamp every photo with the moment it was taken**:

- **The phone sets the time.** Every time the app connects to the camera, by Bluetooth or by
  Wi-Fi, it hands over the phone's current time. The user never sets a clock.
- **Every photo is dated at capture.** The date travels inside the image file itself, so it
  survives a copy off the card into any gallery, and the device also reports it alongside each
  photo so the app can show and order photos by when they were actually taken.
- **Boards without the clock still benefit**, for as long as they stay powered: the time the
  phone hands over is kept across sleep but lost when power is removed.
- **An unknown time is never invented.** A photo taken while the camera does not know the time
  has no date from the device; the app dates it as it does today (when it first learned of
  the photo), with no special marker.

## 2. Shared Contract (firmware ↔ app)

The exact names and encodings live in `contracts/` (HTTP and Bluetooth profiles). This
section says what is exchanged and what it means.

This feature **supersedes** the photo-gallery rule "the device is not asked when a photo was
taken" (`features/2026-09-06-2220-091cb283-photo-gallery`) for every photo taken while the
camera knew the time. Photos without a date keep that feature's fallback unchanged.

### Hardware
- The POC board's **battery-backed real-time clock**: keeps the time while the board is
  unpowered. If the clock reports that it stopped at some point (its battery ran out or was
  removed), the time it holds is not trusted and counts as **unknown**.
- Boards without that clock (the development board, the simulator): the device keeps the
  time it was given across sleep, and loses it when power is removed.
- No new control, indicator or sensor. The user never sets a clock by hand.

### Transport
- **Setting the time** — app→device, on **every** connection, on both transports:
  - Bluetooth: a set-the-time command, sent once the link is ready.
  - Wi-Fi: a request to a dedicated clock resource that carries the time in its address
    and has no body, so a browser sends it without a preliminary permission round trip. It
    follows the existing one-resource-per-concern style of the device's Wi-Fi interface.
- **Reading the time** — device→app, on demand: a read-the-time command over Bluetooth
  (answered on the status channel, like the camera settings), reading the clock resource
  over Wi-Fi. Both answers say whether the
  device knows the time and, if it does, what time it believes it is. Setting the time is
  answered the same way, so the app can confirm it took without a second request.
- **Photo dates** — device→app, wherever the device already describes a photo: each entry
  of the photo list, the response that carries a photo's picture, and the answer to a Wi-Fi
  capture request.

### Data Schema
- **What the app hands over:** the current instant in **UTC**, in whole seconds since the
  Unix epoch, and the phone's current **UTC offset** in minutes east of UTC (for example
  +60 in Paris in winter, -300 in New York in winter). Both transports carry the same two
  values. Instants are accepted from 2024 through the end of 2037 (the device's time range).
- **What the device reports about its clock:** whether the time is known, and when it is,
  the current UTC instant and the offset it was last given.
- **The date of a photo, on the wire:** the UTC instant of capture in whole seconds since
  the Unix epoch. It is **optional**: a photo whose capture time is unknown, and every photo
  taken before this feature, simply has no date. It is never a
  made-up value, never zero.
- **The date of a photo, inside the image file:** the standard "date taken" of the image
  metadata, written as the **phone's local time** at the moment of capture (the UTC instant
  shifted by the last offset the phone handed over), together with that offset in the
  standard companion field, so a gallery app can recover the exact instant. A photo taken
  while the time was unknown carries no date taken at all.
- Photo identifiers, file names and the existing photo list fields are unchanged.

### Behavior
- **Every connection sets the time.** The phone is always the authority: whatever the
  device held before, the time the phone hands over replaces it. There is no "only if
  unset" rule, so drift and a wrong clock self-correct at the next connection.
- **Setting the time never gets in the way.** It does not delay connection setup, a
  capture, or anything the user asked for. The app does not wait for the answer before
  carrying on, and a lost or failed time set is simply retried at the next connection —
  the user is never told.
- **Bluetooth never waits on Wi-Fi.** While the camera is connected by Bluetooth, the time
  travels over Bluetooth only; the app never makes that path depend on an HTTP request
  (known radio-sharing constraint between the two).
- **An implausible time is refused.** A time far in the past or the future, or an offset
  that no time zone uses, is rejected and the device's clock is left as it was. Over Wi-Fi
  the refusal is an error answer; over Bluetooth it is silence, as for the camera settings.
- **Time survives what the hardware allows.** Across sleep on every board; across power
  loss on the board with the battery-backed clock. Lost time is reported as unknown, never
  as an old or default date.
- **Every photo is dated at capture**, from the device's clock at the moment of the shutter,
  in the image file and in what the device reports about the photo, and the two always
  agree. A photo taken while the time is unknown is undated in both places, and stays
  undated: setting the time later never back-dates it.
- **The app shows and orders photos by their date taken** when they have one. A photo
  without one keeps the app's existing fallback (when the phone first learned of it).
- **Backward compatible.** An older app ignores the new date and keeps working; a newer app
  facing older firmware sees no dates and no clock, treats every photo as undated, and its
  time set is harmlessly ignored.
- Device-side uptime used in logs and event stamps is unchanged and stays uptime: knowing the
  wall-clock time does not change those fields.

## 3. Verdict
- **ESP32**: Feasible — no new pin, peripheral, task or library; one clock at runtime seeded from the battery-backed clock at boot. See `esp32_spec.md`.
- **UI**: Feasible — no new dependency, no storage migration, no new screen. See `ui_spec.md`.

## 4. Acceptance Criteria
- [ ] Connecting by Bluetooth sets the device's time to the phone's, without delaying the
      connection or the first capture.
- [ ] Connecting by Wi-Fi sets the device's time to the phone's, including from the web app,
      without delaying the connection or the first capture.
- [ ] The app can tell, on either transport, whether the device knows the time and what
      time it holds.
- [ ] A photo taken after the time was set opens in an ordinary gallery app showing the
      phone's local date and time of the shot.
- [ ] The photo list and the photo itself report the same capture date, and the app shows
      and orders photos by it.
- [ ] On the board with the battery-backed clock, a photo taken after a full power-off and
      power-on, before any reconnection, is still correctly dated.
- [ ] On a board without it, the time survives sleep; after a power-off, photos taken before
      the next connection are undated, not dated to some default.
- [ ] A battery-backed clock that stopped is treated as unknown: photos are undated until the
      next connection sets the time.
- [ ] Photos taken before this feature, or while the time was unknown, show no date from the
      device and fall back to the app's existing behaviour; nothing fails.
- [ ] An implausible time or offset is refused and leaves the clock unchanged.
- [ ] A failed or lost time set is silent to the user and does not block anything.

## 5. Open Questions
- **Daylight-saving changes between connections.** The local time written inside the image
  uses the offset the phone gave at the last connection. If the phone crosses a DST change
  before reconnecting, the written local time is an hour off, while the recorded offset
  keeps the instant exact (and the reported date is always exact). Accepted as a known limitation
  unless reviewers want more (e.g. the phone handing over the zone's rules).
- **Where the device keeps a photo's date.** Whether the reported date is read back
  from the image file or kept alongside it is the device's choice (`esp32_spec.md`), as long
  as the two always agree and the photo list stays cheap to produce.
- **The device status summary does not repeat the clock.** Clock state is answered by
  the clock resource and the Bluetooth clock answer only. If the app finds it needs it in the device status (or in the
  live event stream's snapshot), that is a small additive change — reviewers may ask for it.
- **The Bluetooth capture notice is unchanged.** It still carries only the photo identifier;
  a photo captured over Bluetooth gets its date from the photo list the next time the app
  lists over Wi-Fi (or from the app's own clock at the moment it hears of it, which is
  seconds away). Extending the notice was rejected to avoid breaking its existing parsers.
- **Which clock the device reports as its source** (battery-backed or not) is not exposed.
  The app sets the time every connection regardless, so it has no use for it today.
