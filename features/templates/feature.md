---
id: feat-2026-06-07-2152-db8c5f6a
title: Display firmware & hardware revisions in the middle of the screen using React Native Paper
status: under_review   # under_review | objection_raised | agreed | validated | blocked
created: 2026-06-07
---

# Feature:

## 1. Summary
This feature aims to display the firmware and hardware revisions of the device in the middle of the screen using React Native Paper. The goal is to provide users with clear and accessible information about the device's current firmware and hardware versions.

## 2. Shared Contract (firmware ↔ app)
The single source of truth for what the ESP32 and the UI exchange. Prose for now
(no JSON Schema / codegen yet) — but be precise: exact field names, types, units, ranges.

- `firmware_revision` (string, none) — current firmware version; format: "vX.Y.Z"
- `hardware_revision` (string, none) — current hardware version; format: "vX.Y.Z"

### Transport
- Protocol: BLE GATT
- Direction: device→app
- Cadence / trigger: on-change

## 3. Acceptance Criteria
- [ ] The firmware and hardware revisions are displayed in the middle of the screen using React Native Paper.

## 4. Open Questions
- Are there any unresolved points regarding the display of firmware and hardware revisions?
