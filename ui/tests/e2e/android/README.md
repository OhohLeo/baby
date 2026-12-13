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
| `device-clock.yaml` | **Real ESP32, awake and advertising.** Pairs over Bluetooth; Settings shows the "Device clock" row from the device's `CLOCK:` echo (tags `hardware`, `ble`) |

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
