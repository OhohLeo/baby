---
name: implement-feature
description: "Implement a validated feature: generate ESP32 firmware and UI code from the agreed contract. Use only after the feature is validated."
---
# Implement Feature

## Workflow
1. Confirm `feature.md` is `status: validated` (otherwise stop).
2. **Parallel Agent Invocation**:
   - Call `@esp32` and `@ui` agents **in parallel** to:
     - Generate device-side and frontend code from `/contracts`.
     - Validate against `/contracts` and hardware/UX constraints.
3. **Contract-Driven Code Generation**:
   - **HTTP**: Generate ESP32 HTTP handlers and UI API clients from `/contracts/http/openapi.yaml`.
     - ESP32: Implement `handle_capture()` and `handle_diagnostics()` with strict adherence to response types (`image/jpeg`, `application/json`).
     - UI: Generate `api.ts` (Expo) with typed endpoints (e.g., `fetchSnapshot()`, `fetchDiagnostics()`).
   - **BLE**: Generate ESP32 BLE GATT callbacks and UI BLE hooks from `/contracts/ble/gatt-profile.yaml`.
     - ESP32: Implement `onShutterWrite()`, `onFlashWrite()`, and `onBatteryLevelRead()` with exact UUIDs and properties.
     - UI: Generate `ble.ts` with `toggleFlash()`, `triggerShutter()`, and `subscribeBatteryLevel()`.
4. **Validation**:
   - Ensure generated code matches `/contracts` (e.g., field names, types, UUIDs, properties).
   - Reject deviations (e.g., incorrect UUIDs, unsupported BLE properties).
5. Build / test each side (e.g., `pio run` for firmware, `expo lint` / `tsc` for UI).
6. Append an `implemented:` line to `negotiation.log`.

## Constraints
- Only proceed if `feature.md` is `status: validated`.
- Follow existing code patterns; add tests where practical.
- **Strict Adherence**: Field names, types, and units must match `/contracts` exactly. No deviations.
```
