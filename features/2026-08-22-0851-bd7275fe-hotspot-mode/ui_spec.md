---
spec: ui
status: objection_raised   # under_review | objection_raised | agreed
objection_count: 2
---

# UI Review — Local high-speed connection

## 1. Verdict

**Feasible on Android, and shipping.** Rung 2 (the app creates the network) is built: the
`local-hotspot` Expo module, `services/hotspot.ts`, `switchToWifiHotspot`, the picker segment and
its camera→phone icon. Rung 3 (the user names a network) is built and — importantly — is
**target-aware**, so it already writes the hotspot opcode when the mode says so.

Two objections are open, both about iOS (§2). Neither blocks the Android work.

The design rests on one fact from `esp32_spec.md` §1: the camera cannot tell a router from a
hotspot. Rungs 2 and 3 are therefore the **same flow** with different sources for the credentials,
and the app is the only place the distinction is meaningful — which is exactly where a label
belongs.

## 2. Active Objections

- Field: "Add Deep Links to OS Tethering/Wireless Settings (… iOS `App-Prefs:root=INTERNET_TETHERING`)"
  Issue: `App-Prefs:` is a **non-public URL scheme**. Apps using it are rejected under App Store
  Guideline 2.5.1, and Apple's stated position is that continued use or concealment of non-public
  APIs can lead to developer-account termination. The only public alternative,
  `UIApplication.openSettingsURLString`, opens the app's *own* settings page — not tethering, and
  not Wi-Fi. There is no supported way to deep-link to the iOS tethering screen.
  Proposal: ship the Android deep link only (`android.settings.WIRELESS_SETTINGS` — public, stable,
  and needs no new dependency since `Linking` is already used in `SettingsScreen.tsx`). On iOS,
  provide instructional copy naming the exact path through Settings instead. Users are already
  accustomed to this; a rejected binary helps nobody.
  Location: task brief §2 (UI & Mobile Architecture Specification)
  Status: open

- Field: "iOS & Manual Fallback Flow" as iOS-specific work
  Issue: **iOS is not a build target.** There is no `ui/ios/` directory; `build.sh ui` produces an
  "Expo Android release APK" and nothing else; the native module declares
  `platforms: ["android"]`; and `app.json`'s `ios` block contains one icon line — no bundle
  identifier, no `infoPlist`, no permissions. Anything iOS-specific written now cannot be built,
  run or tested, so it would be unverifiable by construction.
  Proposal: note that the functional iOS path **already exists and needs no iOS-specific work** —
  `WifiManualForm` is target-aware and the native module degrades to `unsupported` on any platform
  where it is not linked, which is precisely what hides rung 2 and leaves rung 3. Revisit when an
  iOS target exists.
  Location: task brief §2
  Status: open

## 3. Resolved Objections

None from this round. (Earlier rounds are in `negotiation.log`.)

## 4. Implementation Notes

### 4.1 Rung 2 — the app creates the network (Android)

`ui/modules/local-hotspot/` wraps `WifiManager.startLocalOnlyHotspot()`. That API was not a
preference; it is the only public one that both **creates** a network and **hands back its
credentials**. The alternatives were checked: `setWifiApEnabled()` left the public SDK at API 26,
`TetheringManager`/`ConnectivityManager.startTethering()` are `@SystemApi` behind
`TETHER_PRIVILEGED`, and `getWifiApConfiguration()` is privileged — so an app can neither switch
the user's Personal Hotspot on nor read its password to forward it.

Lifecycle, in `switchToWifiHotspot`:

1. `beginWifiSwitch` — fails closed with no live BLE link, **before** raising a network nobody
   could be told about.
2. `startHotspot()` — permission requested contextually here, never at startup.
   `NEARBY_WIFI_DEVICES` on API 33+, `ACCESS_FINE_LOCATION` below.
3. Read the generated SSID + passphrase. `getSoftApConfiguration()` on API 30+; the deprecated
   `getWifiConfiguration()` on 26–29, which is the only accessor there.
4. Subscribe **before** writing (the CCCD race), then send the credentials over the live BLE link.
5. Await `WIFI_READY:<ip>`, then prove reachability with `/health` before declaring the mode
   reached.

**Credentials are generated and rotate per session, and that is fine** — nothing has to remember
them, because the camera persists nothing across a power cycle.

**No process binding.** The phone owns the tether interface, so the route to the camera is a
directly-connected subnet rather than a separate `Network` to pin to — and LOHS hands the caller no
`Network` object anyway. This is the one unproven part of the design; see §5.

**Teardown discipline.** The hotspot is stopped on every failure after it is raised — a phone left
hosting a network nobody joined drains its battery for no one. The ordering rule is absolute:
anything that must still talk HTTP to the camera runs **before** `stopHotspot()`, because after it
there is no route.

### 4.2 Rung 3 — the user names a network

`WifiManualForm`, reached for `wifi_network` always, and for `wifi_hotspot` when the user's own
hotspot is already running. It is target-aware:

```
target === 'wifi_hotspot' ? ble.startHotspot(...) : ble.connectWifi(...)
```

Both walk the identical scan → pick → password → verify path and differ only in the opcode written
and the mode recorded — because, per `esp32_spec.md` §1, the camera cannot tell them apart either.

Scan bounds: `WIFI_SCAN_RESPONSE_TIMEOUT_MS` (8 s) per attempt, `WIFI_SCAN_MAX_ATTEMPTS` (3) before
the failure surface; association failures auto-rescan up to `WIFI_AUTO_RESCAN_MAX` (2) with
backoff. **This is where retry lives** — see `esp32_spec.md` §2 for why it is not on the device.

The form stays MOUNTED across submit, rendering nothing while the switch runs, because it owns the
BLE subscription that `WIFI_READY:` arrives on. Unmounting it mid-attempt loses the answer.

### 4.3 The user's own hotspot is used, not fought

When `startLocalOnlyHotspot` reports `tethering-active`, the user already has a hotspot up. Android
permits only one, so the app cannot add its own — but that running network is **better** than the
one it would have created: it carries real internet and does not disconnect the user's other
devices.

So this is **not a failure**. The switch hands over to rung 3 with the mode unchanged: the camera
scans, the user picks their own hotspot, and the app writes the hotspot opcode — so the mode label
and icon stay correct.

Telling the user to turn it off would be wrong twice: it costs them internet sharing, and it is a
dead end, because no public API could turn it back on for them.

### 4.4 Deep links (contested — see §2)

**Android**: `Linking.sendIntent('android.settings.WIRELESS_SETTINGS')` — public and stable. **No
new dependency**: `Linking` from `react-native` is already used for the permission banner
(`SettingsScreen.tsx`). `expo-intent-launcher` is deliberately **not** added; `ui/AGENTS.md`
forbids new dependencies without an explicit decision and this one buys nothing.

**iOS**: copy only, per §2. Recommended wording pattern, naming the path rather than promising a
jump: *"Settings → Personal Hotspot. The password is shown on that screen — enter it here."*

**Where to find the password** (both platforms). The app cannot read it — that is the whole reason
rung 3 exists — so the copy must be specific enough to act on:
- Android: Settings → Network & internet → Hotspot & tethering → Wi-Fi hotspot → Hotspot password.
- iOS: Settings → Personal Hotspot → Wi-Fi Password.

### 4.5 Modes and the picker

`ConnectionMode = 'off' | 'bluetooth' | 'wifi_hotspot' | 'wifi_network'`.

Unavailable options are **hidden, not disabled** — a disabled control reads as "not yet", and these
are not reachable at all:
- the *other* Wi-Fi mode while on Wi-Fi (changing networks is a BLE request, and BLE is down);
- `wifi_hotspot` where the phone cannot create a network (web, iOS, Android < 26).

Bluetooth is the exception: disabled with a hint rather than hidden, because it is a core mode the
user must still see.

Icons distinguish the two Wi-Fi modes by **destination**: `camera → phone` for the hotspot,
`camera → wi-fi` for the household network. Both start at the camera, matching the fact that the
camera is the one joining.

### 4.6 Storage migration

`connectionModeOf` is the single choke point. A persisted `'wifi_direct'` record maps to
**`'bluetooth'`**, not to a Wi-Fi mode: it describes a camera serving its own network, a capability
the firmware no longer has, so resolving it to a live Wi-Fi mode would claim something that session
never had.

## 5. Known Risk

**Unproven: that an unbound socket reaches the camera on the tether subnet** rather than leaving
over cellular. With the phone hosting there is no `Network` to bind the process to, and the routing
behaviour has not been confirmed on hardware.

The design contains the risk rather than betting on it: §4.1 step 5 verifies with `/health` before
declaring success, and every failure path tears the hotspot down. The symptom of the risk is
therefore **a reported failed switch**, not a mode that silently does not work.

If the bench disproves it, the fix is small because rung 3 already exists and is target-aware:
route every hotspot switch through it instead of only the `tethering-active` case. That variant
would also work on iOS the day there is an iOS target.

## 6. Defects found while writing this spec

Real, and none blocks the specification. Recorded in `negotiation.log`.

1. **`addHotspotStoppedListener` has no subscriber.** The native module emits `onHotspotStopped`
   when the OS reclaims the hotspot; nothing listens, so the user sees only HTTP timeouts. The most
   substantive gap.
2. **Dismissing the modal never calls `stopHotspot()`.** A hotspot raised and then abandoned at the
   verify step stays up until the process dies.
3. **`failureKey` has no `tethering-active` case** — harmless only because that reason is never
   paired with `state: 'failed'` today. Fragile.
4. **`switchToWifiHotspot`'s `fetchHealth` omits `httpRetryDeviceHooks`**, which rung 3 passes, so
   the automatic verify has no retry-spinner wiring.
5. **Dead references**: `START_AP` in `utils/wifi-provisioning.ts` and `types/device.ts`, and an
   i18n comment block naming removed keys.

## 7. Examples

- `ui/modules/local-hotspot/android/src/main/java/expo/modules/localhotspot/LocalHotspotModule.kt`
  — why LOHS is the only usable API, and credential reading per API level.
- `ui/src/services/transport-switch.ts` — `switchToWifiHotspot`, including the `tethering-active`
  hand-over.
- `ui/src/components/WifiManualForm.tsx` — the target-aware scan/pick/password flow.
- `ui/src/components/ConnectionModePicker.tsx` — hidden-not-disabled rules and the mode icons.
