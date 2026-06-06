---
id: feat-xxxx
title: <feature name>
status: under_review   # under_review | objection_raised | agreed | validated | blocked
created: <YYYY-MM-DD>
---

# Feature: <name>

## 1. Summary
<One paragraph: the problem this solves and the goal. No implementation detail.>

## 2. Shared Contract (firmware ↔ app)
The single source of truth for what the ESP32 and the UI exchange. Prose for now
(no JSON Schema / codegen yet) — but be precise: exact field names, types, units, ranges.

- `field_name` (type, unit) — description; range/constraints
  - e.g. `temperature` (float, °C) — current reading; range -40..125
  - e.g. `interval_ms` (uint16, ms) — telemetry cadence; 100..60000

### Transport
- Protocol: <BLE GATT | Wi-Fi/MQTT | HTTP/REST | serial>
- Direction: <device→app | app→device | bidirectional>
- Cadence / trigger: <e.g. 1 Hz telemetry, or on-change>

## 3. Acceptance Criteria
- [ ] <observable behaviour that proves the feature works end-to-end>

## 4. Open Questions
- <unresolved points for the negotiation>
