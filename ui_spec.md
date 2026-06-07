```markdown
---
status: agreed
---

## UI Specifications

### Device Information Display

- **Field**: `/device-info` endpoint
  **Issue**: Missing `label` for UI display (required per `/contracts/http/openapi.yaml`).
  **Suggested Fix**: Add `label: "Device Information"` to the schema.
  **Status**: agreed

- **Field**: `ble.firmwareRevision`
  **Issue**: Missing `label` for UI display (required per `/contracts/ble/gatt-profile.yaml).
  **Suggested Fix**: Add `label: "Firmware Revision"` to the schema.
  **Status**: agreed

- **Field**: `ble.hardwareRevision`
  **Issue**: Missing `label` for UI display (required per `/contracts/ble/gatt-profile.yaml).
  **Suggested Fix**: Add `label: "Hardware Revision"` to the schema.
  **Status**: agreed

```