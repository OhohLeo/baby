# Android E2E Tests (Maestro)

Maestro YAML flows that drive the real Expo app on a physical Android device via ADB.

## Prerequisites

1. **Maestro** installed (`maestro --version` should show 2.6+)
2. **ADB** installed and in PATH (`adb --version`)
3. **USB debugging enabled** on the Android device
4. **JDK 21** installed (`sudo apt-get install openjdk-21-jdk-headless`)

## Building the App

Use a **release** build. The release variant embeds the JS bundle into the APK,
so it runs standalone under Maestro with no dev server. The release build type
is signed with the debug keystore (see `android/app/build.gradle`), so no extra
signing setup is needed.

```bash
# From the repo root: builds the release APK and installs it on the device.
./build.sh ui

# Build only, skip the adb install step:
./build.sh ui --no-install

# Or directly from ui/:
cd ui && ./build.sh

# Or manually:
npx expo prebuild --platform android   # first time only
cd android && ./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```

The app package name is `com.anonymous.ui`.

## Device Setup

```bash
# Verify device is connected and authorized
adb devices
# Should show: <device-id>  device

# If "no permissions" appears, add udev rules:
sudo bash -c 'echo "SUBSYSTEM==\"usb\", ATTR{idVendor}==\"2e8a\", MODE=\"0666\"" > /etc/udev/rules.d/51-android.rules'
sudo udevadm control --reload-rules && sudo udevadm trigger
```

## Running Tests

```bash
# From repository root
./tests.sh e2e android

# Or directly with Maestro
maestro test ui/tests/e2e/android/flows/
```

Note the direct-Maestro form runs **every** flow in the directory, including the
`wifi-ap`-tagged ones that cannot pass on their own (see below). `./tests.sh e2e
android` passes `--exclude-tags wifi-ap` for exactly that reason.

## Wi-Fi SoftAP journey (`wifi-ap`)

```bash
./tests.sh e2e android wifi-ap
```

Drives the full cross-transport journey against **real hardware**: connect to
the ESP32-S3 over BLE, raise its SoftAP, read back the device IP, join the phone
to that AP, capture a photo over BLE, and fetch the JPEG back over HTTP.

### Two join modes

The **app** now joins the hotspot itself, via `WifiNetworkSpecifier` +
`ConnectivityManager.requestNetwork` + `bindProcessToNetwork`. That is what a real
user does, and it is also what defeats Android's captive-portal probe on an
internet-less AP. `WIFI_AP_JOIN` selects who joins:

| | `WIFI_AP_JOIN=app` (default) | `WIFI_AP_JOIN=adb` |
|---|---|---|
| Who joins | the app (system consent dialog) | `tests.sh`, `cmd wifi connect-network` |
| Flows | `wifi-ap-journey.yaml` (one invocation, establish + photo) | `wifi-ap-establish.yaml`, then the adb join, then `wifi-ap-photo.yaml` |
| Mobile data | **left ON** — proves `bindProcessToNetwork` beats a working default route | turned off, so the AP is the only route |
| Host HTTP probe | none possible — `adb shell` is not the bound process | `nc` probe of `/health` + `/status` |
| Device-side witness | `SoftAP stations=1` in the serial log | the `nc` probe |

Keep the `adb` mode working: it exercises the firmware half of the journey without
depending on the consent dialog, so a firmware regression stays diagnosable when
the app-side join is broken, and vice versa.

**The consent dialog is the main flake risk in `app` mode.** No adb verb on this
build can pre-approve a specifier request, so `wifi-ap-dialog.yaml` taps it —
conditionally, over several spellings, because the labels are OEM/locale/API
dependent and because Android *skips the dialog entirely* once the AP has been
approved for this app. On first run, confirm the wording:

```bash
maestro hierarchy | grep -iE 'baby|connect|allow'
```

If it cannot be matched, the app falls back to its manual-join instructions and
the run fails on the preview assertion in `wifi-ap-photo.yaml` — a legible symptom
with a known cause. Fix the dialog flow; do not loosen the preview assertions.

`wifi-ap-photo.yaml` deliberately has **no `launchApp`**. Maestro's `launchApp`
force-stops by default, which both drops the BLE session (disabling the Capture
button) and releases the local-only network — that network belongs to the
*process* that requested it, so restarting the app unbinds the only route to
`192.168.4.1`. Merging everything into `wifi-ap-journey.yaml` makes that
structural rather than a comment.

**Preconditions.**

- The ESP32-S3 powered, flashed, and **awake** — it deep-sleeps after 120 s idle,
  so press the shutter button first.
- The phone **unlocked**. Maestro cannot get past a secure lockscreen, and every
  flow fails with `Assertion is false: "Settings" is visible` when the screen is
  dozing or locked — which looks like a selector bug but is not.
- Bluetooth and location permissions granted. `app` mode additionally needs
  **`NEARBY_WIFI_DEVICES`** (required for `requestNetwork` with a
  `WifiNetworkSpecifier` since API 33); `tests.sh` pre-grants it with `pm grant`
  so no dialog blocks the run, and leaves it granted afterwards.
  `ACCESS_LOCAL_NETWORK` is **not** needed at the current `targetSdk 36` — Android
  16's Local Network Protection is opt-in, and only becomes mandatory for apps
  targeting API 37.
- The SoftAP accepts exactly **one client**, so neither the host nor any other
  machine may be joined to `baby`.
- **An APK built with `ui/plugins/with-local-http`.** The app targets SDK 36,
  where Android blocks cleartext HTTP by default, and only the *debug* manifest
  carried `usesCleartextTraffic`. Without the plugin the release APK cannot
  reach `http://192.168.4.1` at all — `fetchHealth` fails and the photo preview
  never loads. `ui/android/` is git-ignored, so it must come from prebuild:

  ```bash
  cd ui && npx expo prebuild --platform android
  ./build.sh ui --deploy   # release build AND install
  ```

  **`--deploy` is not optional here.** Plain `./build.sh ui` builds the APK and
  prints `Skipping install (no --deploy)`, so the *old* APK keeps running and
  the symptom is baffling: `tests.sh`'s own `nc` probe reaches the device fine
  while the app shows "Preview needs Wi-Fi", because only the app is subject to
  the cleartext policy. Confirm what is actually installed with:

  ```bash
  adb shell dumpsys package com.anonymous.ui | grep lastUpdateTime
  ls -l ui/android/app/build/outputs/apk/release/app-release.apk
  ```

**Phone state is mutated and restored.** For the duration of the run `tests.sh`
turns mobile data off, sets `captive_portal_mode=0`, and enables Wi-Fi. The
SoftAP has no internet, so without this Android marks it unusable and routes the
app's requests back to cellular, where `192.168.4.1` does not exist. A `trap`
restores all three (and forgets the network) even when a flow fails.

Device-side assertions come from the serial log, captured via `esp32-s3/log.sh`
during the run (needs `jq`; it holds `/dev/ttyACM0` exclusively): `SoftAP
started`, `HTTP server started on port 80`, `transport … -> wifi_ap`, and
`[SAVED] /photos/photo_…`. Maestro can only see the UI, so the BLE token order
and the `GET /status` JSON are asserted there rather than in the flows.

## Locale

The app follows the device's system locale (via `expo-localization`), so on a
French device every string — including `accessibilityLabel`s — renders in
French and English assertions fail. To keep the flows deterministic, `tests.sh`
pins the app's per-app locale to English before running:

```bash
adb shell cmd locale set-app-locales com.anonymous.ui --locales en
```

This requires **Android 13+ (API 33)**. When running Maestro directly (not via
`tests.sh`), run that command first, or ensure the device is set to English.

## Flow Files

| File | Description |
|------|-------------|
| `app.yaml` | App loads and shows the Settings screen |
| `theme-toggle.yaml` | Theme toggle visibility and click |
| `device-connectivity.yaml` | Devices sheet, Wi-Fi tab, manual HTTP entry |
| `bluetooth-permission.yaml` | Permission banner asks for Bluetooth + location |
| `i18n-locale-switching.yaml` | Language switching en → fr → en |
| `settings-wifi-provisioning.yaml` | Settings offers no Wi-Fi surface of its own — provisioning lives in the connection modal |
| `connection-mode-toggle.yaml` | Connection-mode picker renders its segments (state-conditional; drives no switch) |
| `wifi-ap-journey.yaml` | *(tag `wifi-ap`)* the whole SoftAP journey; composes establish + photo via `runFlow` |
| `wifi-ap-establish.yaml` | *(tag `wifi-ap`)* BLE connect → SoftAP → consent dialog → device IP |
| `wifi-ap-dialog.yaml` | *(tag `wifi-ap`)* conditional taps on the platform local-network consent dialog; `runFlow`-ed from *inside* establish, because the dialog pops while establish is still polling for the IP |
| `wifi-ap-photo.yaml` | *(tag `wifi-ap`)* capture + preview over the AP (`POST /capture` — BLE is already torn down by the exclusivity invariant) |
| `wifi-ap-reconnect.yaml` | *(tag `wifi-ap`)* `WIFI_AP_STABILITY=1` leg: after tests.sh backgrounds/re-foregrounds the app, prove the automatic AP re-join with a second capture |
| `wifi-ap-to-ble.yaml` | *(tag `wifi-ap`)* default closing leg, run by tests.sh in the same process: tap **Bluetooth** in the picker → the app sends the bodiless `POST /bluetooth` over the AP → firmware advertises BLE beside the kept AP, confirms `TRANSPORT:ble` on the app's subscribe, then tears the AP down → BLE session back (`WIFI_AP_RETURN=0` skips it) |
| `wifi-ap-ble-restored.yaml` | *(tag `wifi-ap`)* assertion-only tail shared by `wifi-ap-to-ble.yaml` and the `WIFI_AP_FALLBACK=1` phase: no "Switching to Bluetooth…"/failure copy, `Bluetooth Connected` glyph, no `Wi-Fi Connected`, no `192.168.4.1` |

`bluetooth-permission.yaml` expects the runtime permissions to still be
ungranted (i.e. a fresh install). Re-running it on a device that already
granted them needs a revoke first — see the header of the flow file.

## Selectors

The app defines **no `testID`s** — interactive elements carry only an
`accessibilityLabel`. On Android that becomes the view's `contentDescription`,
which Maestro matches with its **text** matcher, *not* the `id:` matcher (`id:`
matches `resource-id`/`testID`). So flows select by the visible text or the
English `accessibilityLabel`, e.g. `tapOn: "Toggle theme"`.

If a selector fails, dump the live hierarchy to see the available text and
labels:

```bash
maestro hierarchy | grep -oE '"(text|accessibilityText)" : "[^"]+"' | grep -v ': ""'
```
