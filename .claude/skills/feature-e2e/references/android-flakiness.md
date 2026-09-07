# Android E2E flakiness — Maestro traps

Maestro flows drive the **release APK** on a physical device over ADB, with the per-app locale
pinned to English (Android 13+). This app ships **no testIDs**: assert on visible text and
accessibility labels. If an element cannot be addressed that way, that is a production gap —
report it rather than reaching for a positional selector.

## Rules
- **Determinism over delays.** Prefer `assertVisible` / `assertNotVisible` and
  `extendedWaitUntil` over a fixed `delay`. A flaky flow has a cause — animation timing, network
  latency, app hydration — find it before adding time.
- **Locale.** Flows assert English strings; the runner pins the per-app locale. Never assert on a
  string that i18n can move without the flow noticing.
- **Lifecycle.** Use `clearState: true` when a flow needs a clean slate, and make sure the app is
  terminated between flows so state does not leak.
- **Mobile reality.** Account for touch behaviour the web path never sees: swipe gestures,
  keyboard show/hide (`inputText`, `hideKeyboard`), safe areas, the hardware back button,
  pull-to-refresh. Grant Bluetooth/location permissions in flow setup for BLE features.
- **Device state.** Known network before each flow: Wi-Fi reaching the Prism mock, or the ESP32
  hotspot for the `hotspot` sub-target.
- **Contract-driven.** Every API assertion ties back to `contracts/http/openapi.yaml`. A missing
  endpoint means the contract needs updating, not the test skipping.
- **Coexistence trap.** While BLE is connected, Wi-Fi TCP starves — never write a step that waits
  on HTTP during that window.

## Symptom → cause → fix
| Symptom | Root cause | Fix |
|---|---|---|
| Element not found | Text changed, or the element has no accessible label | Assert on the real visible label; report a missing `accessibilityLabel` |
| Element found but not tappable | Animation in flight, or element obscured | `extendedWaitUntil` on visibility before the tap |
| Tap registers, nothing happens | App not hydrated, or wrong screen state | `assertVisible` on screen-specific content first |
| Network request fails | Wrong Wi-Fi, or the Prism container is down | Check the ADB network and container health |
| Hangs waiting on HTTP | BLE connected — Wi-Fi TCP starved by coexistence | Restructure the step; do not gate on HTTP in that window |
| App crash | Unhandled exception or native module failure | `adb logcat` for the stack trace; report as a production gap |
