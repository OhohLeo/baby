---
id: feat-1857cf03-bb22-4f6e-920d-06f3730232dc
title: USB mass-storage SD card sharing
status: under_review   # under_review | objection_raised | agreed | validated | blocked
created: 2026-08-13
---

# Feature: USB mass-storage SD card sharing

## 1. Summary
When the device is plugged into a computer or an Android phone, its memory card appears as
an ordinary removable drive, so photos can be copied off with a normal file manager instead
of a wireless transfer session.

Today the only way to retrieve photos is a BLE or SoftAP transfer, which is slow for a full
card and ties up the phone. Direct drag-and-drop over the cable turns bulk retrieval into a
few seconds of copying, and it works from any host operating system without the companion
app installed.

Because the card can only be used by one side at a time, the device hands ownership over
while the host is connected and takes it back afterwards. The user can also turn the
sharing behaviour off without unplugging the cable, so the camera stays usable while
charging.

## 2. Shared Contract (firmware ↔ app)

### Hardware
- The device's existing memory card, shared with the host over the existing cable
  connection. No new hardware components.

### Transport
- Protocol: N/A for the companion app — the card is exposed directly to the host operating
  system as a standard removable storage device. No BLE or HTTP contract changes.
- Direction: bidirectional between device and host computer (the host may read and write).
- Cadence / trigger: on-demand, driven by the cable being connected or disconnected and by
  the user's on/off preference.

### Data Schema
- The host sees the card's existing contents unchanged: the photo folder and the system log
  file, with the same names the device already uses.
- No new file formats and no new naming conventions are introduced.

### Behavior
- While a host is connected and sharing is enabled, the card belongs to the host and the
  device does not write to it.
- Photo capture is paused for the duration. A capture requested while the card is shared is
  refused rather than silently lost, and it is clear to the user that it did not happen.
- An in-progress photo write always completes before the card is handed over — the handover
  never interrupts a write.
- When the host disconnects, ejects the drive, or the user turns sharing off, the card
  returns to the device and photo capture resumes automatically.
- The user can turn sharing on and off while the cable stays plugged in.
- The device does not power itself down while the host is using the card.
- Error handling: if the card cannot be handed over or taken back, the device keeps the
  camera working with whatever it can still reach and records the failure; a missing or
  faulty card is reported rather than presented to the host as an empty drive.

## 3. Verdict
- **ESP32**: Feasible. See `esp32_spec.md` for the technical validation, the constraint that
  forces an off-by-default build toggle, and the card-ownership handover design.
- **UI**: N/A — no companion-app surface. The host operating system provides the entire user
  experience, and neither the BLE nor the HTTP contract changes.

## 4. Acceptance Criteria
- [ ] Plugging the device into a computer makes the memory card appear as a removable drive.
- [ ] Photos already on the card can be read and copied from the host.
- [ ] Files written from the host are present on the card once the device takes it back.
- [ ] A photo capture in progress when the cable is connected finishes before the card is
      handed to the host.
- [ ] Photo capture is refused, not silently dropped, while the host owns the card.
- [ ] Ejecting the drive from the host returns the card to the device and capture works again.
- [ ] Unplugging the cable returns the card to the device and capture works again.
- [ ] Sharing can be turned off and back on with the cable still connected.
- [ ] The device does not power down on its own while the host owns the card.
- [ ] Existing behaviour is unchanged when the feature is not built in.

## 5. Open Questions
- Reporting "card is shared with a host" to the companion app would need a contract change
  and is deliberately out of scope for this round; capture simply fails while sharing is
  active. See `esp32_spec.md` §4 "Deferred scope".
- Whether the status indicator should show a distinct sharing state is left to a follow-up,
  since the indicator's behaviour is defined by a separate feature.
