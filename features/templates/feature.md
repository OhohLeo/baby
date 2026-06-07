---
id: feat-xxxx
title: Display firmware & hardware revisions in the middle of the screen using React Native Paper
status: under_review   # under_review | objection_raised | agreed | validated | blocked
created: <YYYY-MM-DD>
---

# Feature:

## 1. Summary
This feature aims to display the firmware and hardware revisions of the device in the middle of the screen using React Native Paper. The goal is to provide users with clear and accessible information about the device's current firmware and hardware versions.

## 2. Shared Contract (firmware ↔ app)
The single source of truth for what the ESP32 and the UI exchange. Prose for now
(no JSON Schema / codegen yet) — but be precise: exact field names, types, units, ranges.

- `field_name` (type, unit) — description; range/constraints
  - e.g. `temperature` (float, °C) — current reading; range -40..125
  - e.g. `interval_ms` (uint16, ms) — telemetry cadence; 100..60000

### Transport
- Protocol: BLE GATT
- Direction: device→app
- Cadence / trigger: on-change

## 3. Acceptance Criteria
- [ ] The firmware and hardware revisions are displayed in the middle of the screen using React Native Paper.

## 4. Open Questions
- Are there any unresolved points regarding the display of firmware and hardware revisions?
