---
id: 2026-09-06-2203-aa8ba396-dual-transport-notifications
title: Dual-transport notifications — the same events on Bluetooth and on Wi-Fi
status: validated   # under_review | objection_raised | agreed | validated | blocked
created: 2026-09-06
---

# Feature: Dual-transport notifications — the same events on Bluetooth and on Wi-Fi

## 1. Summary

The device tells the app when things happen: a photo was taken, a network was
joined, the connection is about to change, the settings were applied, the
device is going to sleep. It also streams its log lines. **All of this only
exists over Bluetooth.**

The moment the user moves the device onto Wi-Fi, every one of those messages
stops. Nothing announces a photo. Nothing announces a failure. The log feed
goes silent and stays silent — there is no way to read the device's logs over
Wi-Fi at all. The app compensates by asking the device the same questions over
and over, and by guessing when it cannot ask.

This is not a small gap in one screen. It is the difference between an app that
is told what happened and an app that has to keep checking, and the user feels
it as a device that goes quiet exactly when they have put it on the network
they intend to leave it on.

This feature gives the Wi-Fi link the same push channel the Bluetooth link has
always had, so that **the two connections carry the same events, with the same
meaning, in the same order**. Switching between them becomes something the user
does without the app losing anything.

### The two connections are never up at the same time

The device keeps one radio alive at a time — that is a deliberate, hard-won
property and this feature does not change it. So "the same events on both" does
not mean "sent twice". It means: whichever connection is currently up carries
the full set, and the app receives the same thing either way.

There is one short, already-existing moment during a switch to Bluetooth where
both links are briefly alive. During it an event may legitimately arrive twice,
once on each link. The app is expected to recognise a repeat as the same event.

### The app should not have to know which connection it is on

Today the code that reacts to a photo, or to a connection change, is written
against Bluetooth specifically, and there are several copies of the same
message-reading logic. After this feature the app subscribes once, to two named
streams — device events, and log lines — and the transport underneath is an
implementation detail it does not consult.

### What arrives when a Wi-Fi listener first attaches

A listener that attaches over Wi-Fi has missed whatever happened before it
attached — including, always, the messages announcing the very connection it is
now using, which are necessarily sent before the Wi-Fi service exists. So the
device sends a fresh summary of its current situation to each newly attached
listener, immediately. Nobody has to infer state from silence.

## 2. Shared Contract (firmware ↔ app)

### Hardware

- No new hardware, no new wiring, no new component. This feature is entirely
  about how existing information reaches the app.
- No new sensor readings. Only facts the device already knows are reported —
  notably, **battery level is not part of this feature**: the board has no way
  to measure it, and inventing a value would be worse than omitting one.

### Transport

- Protocol: BLE **and** Wi-Fi. Both are required, not one or the other.
- Direction: device → app (push). This feature adds no new commands.
- Cadence / trigger: event-driven, whenever something happens. Plus a low-rate
  heartbeat over Wi-Fi so a listener can tell a quiet device from a dead link.
- The Bluetooth side is **unchanged on the wire**. Everything already working
  keeps working, byte for byte. The Wi-Fi side is new.
- A small, bounded number of Wi-Fi listeners is supported at once; beyond it the
  device refuses further ones rather than degrading for everybody.

### Data Schema

- **Two named streams**, matching the two that Bluetooth already offers: one for
  device events, one for log lines.
- The **device event vocabulary is shared**. The set of things the device can
  announce, and the meaning of each, is one list — not one list per transport.
  A message added later is added once and reaches both.
- Each device event carries what it announces, its accompanying detail when it
  has one, and the device's own notion of how long it has been running.
- The summary sent to a newly attached Wi-Fi listener additionally carries the
  free space remaining for photos. That figure is **not** attached to every
  event: reading it disturbs the storage the device uses to save pictures, and
  doing that on every event would slow down the thing the user actually cares
  about.
- **Log lines are already defined once** and are reported unchanged. The
  existing definition is reused exactly, so a log line means the same thing on
  both connections without a translation step.
- The app must ignore anything it does not recognise, on both connections — the
  rule that already applies to Bluetooth.

### Behavior

- Every event the app receives over Bluetooth today, it receives over Wi-Fi too,
  with the same name and the same detail.
- **Log lines are opt-in over Wi-Fi**, as they already are over Bluetooth: a
  listener that has not asked for them does not get the firehose.
- At most one log feed is active per device at a time. Reading logs on one
  connection stops reading them on the other.
- A newly attached Wi-Fi listener is sent a summary of the current situation
  straight away.
- When the device changes connection, the event announcing it reaches the
  listener **before** the connection it is leaving goes away — the app learns
  what is happening from the link that is about to close, not by noticing it
  closed.
- When the Wi-Fi link disappears, listeners are closed cleanly rather than left
  hanging, so the app can react instead of waiting.
- Losing a Wi-Fi listener is recoverable: the app re-attaches on its own, and
  the summary on re-attach means it does not need to have kept anything.
- Everything else is unchanged: how photos are triggered, stored, named and
  numbered; how the device sleeps; how settings are read and written; how the
  user switches connection.

## 3. Verdict
- **ESP32**: Feasible — see `esp32_spec.md` (`status: agreed`, `objection_count: 0`).
- **UI**: Feasible — see `ui_spec.md` (`status: agreed`, `objection_count: 0`).
- **Shared contract**: the two arbitrations that shaped it — a full move to an
  asynchronous web server for the push channel, and client-side normalisation
  instead of a breaking change to the Bluetooth wire format — were decided by
  HITL on 2026-09-06 and are recorded as resolved objections in both specs.

## 4. Acceptance Criteria
- [ ] With the device on Wi-Fi, taking a photo produces the same announcement in
      the app as taking one over Bluetooth, carrying the same photo identifier.
- [ ] With the device on Wi-Fi, the log feed shows live log lines, and each line
      reads identically to the same line seen over Bluetooth.
- [ ] A listener attaching over Wi-Fi is told which connection the device is on,
      and how much photo storage is free, without asking.
- [ ] Switching from Wi-Fi to Bluetooth delivers the announcement of the switch
      over Wi-Fi before the Wi-Fi service stops.
- [ ] A failed switch back to Bluetooth leaves the Wi-Fi listener attached and
      still receiving events.
- [ ] Requesting sleep while a Wi-Fi listener is attached puts the device to
      sleep normally, with no restart and no lost shutdown announcement.
- [ ] Downloading a photo while a Wi-Fi listener is attached works, and neither
      one starves the other.
- [ ] A listener that stops reading does not prevent other requests from being
      served and does not restart the device.
- [ ] Everything the app does over Bluetooth today behaves exactly as before.
- [ ] Contracts lint clean: `yarn workspace iot-contracts run validate-all`.

## 5. Open Questions
- Whether the pulled log endpoint that was ratified earlier and never built is
  still wanted once logs are pushed over Wi-Fi. It is deliberately **not**
  implemented here: the way log lines are currently held cannot serve a reader
  and a live feed at the same time without one eating the other's lines, and
  fixing that is its own design conversation. Revisit once this ships.
- Whether events should also be delivered while the app is in the background.
  Out of scope: that is an operating-system notification concern, not a
  transport one, and the app has no such capability today.
