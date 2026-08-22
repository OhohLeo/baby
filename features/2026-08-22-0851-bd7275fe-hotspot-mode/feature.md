---
id: 2026-08-22-0851-bd7275fe-hotspot-mode
title: Local high-speed connection — phone-hosted hotspot, with an offline fallback ladder
status: under_review   # under_review | objection_raised | agreed | validated | blocked
created: 2026-08-22
---

# Feature: Local high-speed connection without giving up the phone's internet

## 1. Summary

The camera and the app talk over two channels. Bluetooth is always available and is how the app
finds, wakes and instructs the camera — but it is far too slow to carry photographs. For those the
two need a local network, and getting onto one has been the weak point of the product.

**Nothing in this system talks to a server.** There is no account, no cloud, no relay. Every
exchange is between the phone in the user's hand and the camera in the room. That is a deliberate
property worth protecting, and it is why the connection has to be established locally rather than
negotiated through anything on the internet.

The previous arrangement had the camera create its own network for the phone to join. It worked,
but it cost the user their mobile internet for the whole session: a network with nothing behind it
looks broken to a phone, which quietly sends the app's traffic back out over mobile data — where
the camera does not exist. Everything built to work around that was a tax on a product that is
supposed to be simple.

**This feature turns the relationship around: the phone hosts the network, and the camera joins
it.** The phone keeps its internet — it is the one sharing it — and there is no longer a network
without a purpose for the operating system to reject.

The outcome for the user: they pick a connection mode, the camera joins, photographs transfer at
local-network speed, and their phone keeps working normally throughout.

## 2. Shared Contract (firmware ↔ app)

### Hardware
- Unchanged. One camera board, one shared 2.4 GHz radio, one button, one status light.

### Transport
- Protocol: Bluetooth for control and setup; local Wi-Fi for photographs.
- Direction: bidirectional.
- Cadence / trigger: on demand — the user chooses a connection mode.

### The fallback ladder

Four rungs, tried in order. Each is a complete way to reach the camera, not a partial step, and
the user is never left without one.

| Rung | What happens | When it applies |
|---|---|---|
| **1. Bluetooth control** | The app finds and instructs the camera. Capture works; photo preview does not. | Always. This is how every other rung is set up. |
| **2. The phone creates a network** | The app makes a private local network on the phone and tells the camera how to join it. The user does nothing and types nothing. | Android phones capable of creating one. |
| **3. The user names a network** | The camera lists what it can see; the user picks one and enters its password. This covers the household router **and** a hotspot the user turned on themselves. | Everywhere else, and whenever rung 2 is refused. |
| **4. Bluetooth stays reachable** | If no network can be established, or one is established and later goes quiet, the camera returns to being findable over Bluetooth. | The safety net. Never absent. |

**Rung 4 is not an extra mechanism.** It is the state the camera boots into, the state it returns
to when a network session goes idle or the link drops, and the state a long button press forces.
Because it is always the resting state, the camera cannot end up unreachable.

**Rungs 2 and 3 are the same thing to the camera.** Whether a network is a household router, a
hotspot the user switched on, or one the app created, the camera joins it the same way. The
distinction exists so the app can describe the connection honestly to the user — not because the
camera behaves differently.

### Behaviour

- **The phone keeps its internet** for the whole of a rung-2 session. This is the point of the
  feature and the thing to protect in any future change.
- **Only one connection at a time.** While the camera is on a network, Bluetooth is off, and vice
  versa. The two radios share one antenna and competing for it makes both unreliable. The single
  exception is the brief overlap while returning to Bluetooth, where the old connection is held
  until the new one is proven.
- **The camera never stores a network.** Every session is set up from scratch. Nothing about a
  connection survives the camera being powered off.
- **A failed attempt costs the user nothing.** The camera stays where it was and says so.
- **A quiet session ends by itself.** After a period with no activity the camera drops its network
  and becomes findable over Bluetooth again, so it does not hold a radio open for an app that has
  gone away.
- **The user's own hotspot is used, not fought.** If the user already has one running, the camera
  joins that rather than the app asking them to turn it off — it is a better network, since it
  carries real internet, and the app could not turn it back on for them afterwards.
- **The light says which channel is live.** It pulses while the camera is joining a network, holds
  steady once connected, and returns to its Bluetooth appearance when the network goes away — so
  the user can tell "working on it" from "connected" without looking at the phone. It reads the
  same whichever network was joined.

### Error handling
- Every refusal names its own remedy rather than reporting that something went wrong. The reasons
  a phone can refuse to create a network are all actionable by the user, and each is stated.
- A failed connection is never silent, and never leaves the app claiming a connection it does not
  have: the camera reporting that it joined is not enough — the app confirms it can actually reach
  it before saying so.

## 3. Verdict
- **ESP32**: Feasible; the device-side capability already exists. See `esp32_spec.md`.
- **UI**: Feasible on Android. Rung 2 is Android-only; rung 3 covers every other platform and is
  already built. See `ui_spec.md`.

## 4. Acceptance Criteria
- [ ] The user can establish a local connection without leaving the app or typing credentials, on
      a phone that supports it.
- [ ] **The phone's mobile internet keeps working throughout such a session.**
- [ ] Where the phone cannot create a network, the user can still connect by choosing one and
      entering its password.
- [ ] A user who already has their own hotspot running is guided onto it, not asked to turn it off.
- [ ] A photograph can be captured and viewed over the local connection.
- [ ] Whichever rung was used, the camera returns to being findable over Bluetooth when the
      session ends — by choice, by going quiet, or by failing.
- [ ] The status light distinguishes joining from connected, identically for every network kind.
- [ ] Every way the connection can fail tells the user what to do about it.
- [ ] The automated on-device test suite passes **without disabling the phone's mobile data**.

## 5. Open Questions

Three points are contested by the domain specs and are not settled here.

- **Deep link to the phone's tethering settings.** Requested for both platforms. Feasible on
  Android. On iOS the only URL that reaches that screen is not a public one, and shipping it risks
  the app being rejected. See `ui_spec.md` §2.
- **iOS as a target.** The rung-3 path is written and would work on iOS unchanged, but there is no
  iOS build today, so anything iOS-specific cannot be verified. See `ui_spec.md` §2.
- **Connection retries.** The camera deliberately makes exactly one attempt and reports one
  outcome, leaving retrying to the person. Introducing device-side retries would change behaviour
  that was chosen on purpose. See `esp32_spec.md` §2.

Previously settled and recorded here so it is not reopened by accident:

- **The camera hosting its own network was removed** and is not the safety net. Rung 4 is. Bringing
  it back would reintroduce the mobile-internet problem this feature exists to fix.
