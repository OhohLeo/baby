---
id: 2026-09-07-0038-07ac4987-photo-release
title: Photo release — the camera hands its photos to the phone and lets them go
status: under_review   # under_review | objection_raised | agreed | validated | blocked
created: 2026-09-07
---

# Feature: Photo release — the camera hands its photos to the phone and lets them go

## 1. Summary

The photo library made the whole archive browsable from the phone, on the principle that the
camera keeps everything and the phone asks for each photo once. That principle has a ceiling:
the camera's card fills up, and then it stops being able to take photographs.

This feature turns the camera into a **holding area** rather than an archive. A photo waits on
the camera only until the phone has it at full size; then the camera lets it go and the space
comes back for the next one. The phone becomes the only place a photo lives.

Two consequences follow, and both are the point rather than side effects.

**The phone must never lose a photo it has accepted responsibility for.** Once the camera has
released a photo there is no second copy anywhere. Anything that would quietly discard one —
making room, tidying up, an age limit — is forbidden. When the phone is short of space it
**stops accepting** instead, and the camera simply keeps its copies until there is room. The
pipeline stalls where someone can see it rather than eating its own tail.

**Only the phone can say what it holds.** The camera does not conclude that a photo arrived
because it sent it — a transfer can fail after the last byte leaves. The phone tells the camera
what it has verified on its own storage, and the camera releases only that.

### A photo that has just been taken is the one being waited for

Today a newly captured photo is recorded but takes its turn behind everything else, and if
there is nothing else to do it may not be fetched at all. It should be fetched first, whichever
way the camera announced it — over Bluetooth or over Wi-Fi — because it is the photo the person
holding the phone is looking for.

While the camera is on Bluetooth no photograph can travel at all. The announcement is still
recorded, at its real time, and the photo is the first one collected when Wi-Fi returns.

### Existing behaviour that must not change

Browsing, the timeline, the capture control, and the rule that a photo already on the phone
stays visible in every mode.

## 2. Shared Contract (firmware ↔ app)

### Hardware
The existing camera and card. No new hardware.

### Transport
- Protocol: HTTP.
- Direction: app→device for the release, device→app for the listing.
- Cadence / trigger: on demand — after the phone has taken a batch of photos at full size.

Photographs travel over Wi-Fi only, unchanged. A release is a control message and follows the
same rule: it is never attempted while Bluetooth is the active transport.

### Data Schema
- The device can be asked for **the list of photos it currently holds**, as before.
- The device can be told **"everything below this identifier is safely stored elsewhere"**, and
  responds with how many photos it released and how much space that returned.
- The listing continues to report **the highest identifier ever issued**, independently of what
  is still on the card. This is what lets the phone tell "released because collected" apart
  from "the camera's numbering restarted", which are otherwise indistinguishable and mean
  opposite things.

### Behavior
- **A photo is released only after the phone has confirmed holding it**, and the phone confirms
  only what it has verified on its own storage.
- **Releasing is idempotent.** Releasing what is already gone is a success.
- **A photo being taken is never released by a request already in flight**: identifiers only
  ever grow, so a new photo is always outside a range the phone could already have confirmed.
- **A released photo disappearing from the listing is normal**, and is never read as the camera
  having lost or renumbered anything.
- **Nothing derived from a photo outlives it** — a preview must go when its photo goes, or the
  space is not really returned.
- **The phone never discards a photo to make room.** It stops accepting instead.
- **A newly announced photo is collected first**, over either transport.
- Releasing must not interrupt what the user is doing: the camera answers one visitor at a
  time, and freeing space must never delay taking or viewing a photograph.

## 3. Verdict
- **ESP32**: see `esp32_spec.md`.
- **UI**: see `ui_spec.md`.

## 4. Acceptance Criteria
- [ ] The camera lists what it holds, and the phone can browse it on real hardware.
- [ ] After the phone stores a photo at full size, the camera releases it and the space returns.
- [ ] A photo is never released unless the phone verified it on its own storage.
- [ ] Releasing twice is harmless.
- [ ] A photo taken during a release is never released by it.
- [ ] No preview outlives its photograph.
- [ ] The phone never deletes a stored photo to make room; short of space, it stops accepting.
- [ ] A photo announced over either transport is collected before anything else.
- [ ] In Bluetooth mode nothing is requested, and the announced photo is collected first when
      Wi-Fi returns.
- [ ] Contracts lint clean: `yarn workspace iot-contracts run validate-all`.

## 5. Open Questions
- **The camera still has no clock**, so a photo's date remains the moment the phone first
  learned of it (see `2026-09-06-2220-091cb283-photo-gallery`). Releasing does not change that,
  but it makes the phone's copy the only record, so the date is now permanent too.
- **What happens when the phone is full** is defined here as "stop accepting", which leaves the
  camera to fill up and eventually stop capturing. Whether the user should be told, and how, is
  not settled — no surface is proposed in this iteration.
- Releasing over Bluetooth is not offered. It would need the queued release to survive a
  transport change, and there is no evidence yet that anyone waits on it.
