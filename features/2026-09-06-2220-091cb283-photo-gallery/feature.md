---
id: 2026-09-06-2220-091cb283-photo-gallery
title: Photo library — browse the whole archive from the phone
status: under_review   # under_review | objection_raised | agreed | validated | blocked
created: 2026-09-06
---

# Feature: Photo library — browse the whole archive from the phone

## 1. Summary

The app knows exactly one photo per camera: the last one taken. The camera holds hundreds,
and today there is no way to see any of them from the phone. A photo that scrolls past the
preview card is gone as far as the app is concerned.

This feature gives the app a **library**: every photo the camera holds, laid out newest
first, browsable by scrolling, with any one of them openable full screen.

Two principles bound the work.

**The phone hosts the archive.** The camera is a slow origin with one visitor at a time and a
finite battery. Every photo is therefore asked of it **once** and then lives on the phone for
good. The camera is never asked for something it has already given. The user manages none of
this: they scroll, and the library fills itself in.

**The user always sees where a photo sits, even before they can see the photo.** Knowing that
a picture exists and where it belongs is cheap; the pixels are expensive. The library shows
the shape of the whole archive immediately and fills in the pictures behind it, so the list
never grows, jumps or reorders under the user's finger.

### What the user can do

- Open a **Library** destination and scroll the whole archive, newest first, grouped by day.
- Tell at a glance, without reading anything, what the phone actually holds: a photo whose
  place is known but whose picture has not arrived yet looks visibly different from one the
  phone has.
- Jump quickly to an older part of the archive without dragging through everything.
- Open any photo full screen. A photo the phone does not hold yet is fetched first.
- **Take a photo from the library**, and see it appear at the top immediately.

### Existing behaviour is unchanged

The current photo screen — one preview, one capture control — keeps working exactly as it
does today, including its capture behaviour in both connection modes.

## 2. Shared Contract (firmware ↔ app)

### Hardware
The existing camera and the existing storage. No new hardware, no new sensor, no new control.

### Transport
- Protocol: HTTP.
- Direction: device→app for the listing, app→device for the request.
- Cadence / trigger: on demand — when the app opens the library and when it refreshes.

The exclusive-energy-modes rule is unchanged and binding: **photo pixels travel over Wi-Fi
only**. In Bluetooth mode the library still shows the whole archive's shape from what the
phone already knows, and every photo already on the phone stays fully viewable. That is a
normal state, not an error, and it is never presented as one.

### Data Schema
The device can be asked for **the list of photos it holds**. Each entry says which photo it
is and how large it is — the same identifier already announced when a photo is captured, so a
listed photo and a captured photo are the same thing under the same name. The list is ordered
newest first and can be asked for **in parts**, and **incrementally** from a photo the phone
already knows about, so a large archive never has to be produced or carried in one piece.

**The device is not asked when a photo was taken.** It has no clock, so it cannot answer. The
phone records when it first learned of each photo and uses that as the photo's date.

### Behavior
- **Listing a photo never produces its pixels.** The list is identifiers and sizes; the
  picture is a separate request, unchanged from today.
- **Each photo is fetched from the device at most once.** Resuming an interrupted fill
  re-fetches nothing.
- **One request at a time.** The device serves a single visitor; the app never asks it for
  two things at once, and never lets background filling delay something the user asked for.
- **The archive fills newest first**, and a complete browsable list beats a perfect top of
  the list: every photo gets its small picture before any photo gets its large one.
- **A picture already on screen is never replaced** by a placeholder, a spinner or an error.
- **Filling stops and resumes cleanly** — leaving Wi-Fi, backgrounding the app, losing the
  link or pausing it all suspend it, and resuming continues from where it stopped.
- A photo the device fails to give is retried later, silently. The user is not told.
- Asking for a photo the device does not have is answered honestly and changes nothing else.
- If the device's photo numbering restarts, the phone's stored copies for that camera are no
  longer trustworthy and are dropped.

## 3. Verdict
- **ESP32**: Out of scope for this iteration — see §5. The listing capability is specified
  here so the app can be built and tested against it, but no firmware work is undertaken now.
- **UI**: Feasible — see `ui_spec.md`.

## 4. Acceptance Criteria
- [ ] A Library destination exists, before the camera destination, and lists the whole archive.
- [ ] The list is newest first and grouped by day, with the day visible while scrolling it.
- [ ] Three states are visually distinct and never regress: place known, small picture, kept.
- [ ] The archive can be traversed quickly without dragging through every photo.
- [ ] Any photo opens full screen, and one the phone lacks is fetched ahead of the rest.
- [ ] A photo can be taken from the library and appears at the top immediately, as does one
      taken by pressing the button on the camera itself.
- [ ] In Bluetooth mode the library renders completely, no photo request is issued, and
      nothing is coloured as an error.
- [ ] Nothing already on the phone is ever fetched again.
- [ ] Progress is reported while the archive fills, and stops being reported once it is done.
- [ ] Every string exists in English and in French; reduced motion is honoured.
- [ ] Contracts lint clean: `yarn workspace iot-contracts run validate-all`.

## 5. Open Questions

- **The device cannot date a photo.** It has no clock, and adding one is firmware work that
  is out of scope here. Until then the phone dates a photo by **when it first learned of it**,
  which means the first refresh stamps a pre-existing archive with a single day. This is a
  deliberate stopgap, not a design: the library stratifies correctly from that point on, and
  the real answer is a clock on the device. Revisit when firmware work resumes.
- **The listing endpoint is specified but not implemented on the device.** Until it is, the
  library is exercised against the contract mock and shows an empty archive on real hardware.
- **Deleting is not part of this feature.** The device offers no way to remove a photo, so the
  app has nothing to call. A later iteration may let the user free space **on the phone**,
  which is a different promise and must be worded as one.
- Bluetooth carrying the listing (not the pixels) was considered and deferred: it needs
  firmware work, and the honest degrade — show what was last learned over Wi-Fi — costs
  nothing and is already required for the offline case.
