# ESP32 E2E Test Plan

End-to-end tests for BLE/Wi-Fi connectivity feature.

## Test Organization

Tests are organized by user journey:

- `01_system_ready/` - Boot states and system availability
- `02_nominal_capture/` - Standard user workflows  
- `03_robustness_and_limits/` - Edge cases, stress, hardware failures

## Test Plan

See `features/2026-06-20-2224-b5827ece-ble-wifi-connectivity/esp32_spec.md` §6 for the complete E2E test plan with:

- Test scenarios
- Automation steps
- Serial log assertions
- Expected outcomes

## Running E2E Tests

```bash
./test.sh e2e
```

## Test Coverage

- BLE advertising and boot states
- Auto-reconnect with stored credentials
- STA/AP/HOTSPOT mode provisioning
- HTTP file upload and streaming
- Error handling and timeout scenarios
- Storage full conditions
- Malformed command handling
- Concurrent BLE/Wi-Fi stress testing
