---
id: <YYYY-MM-DD-HHmm>-<8hex>-<slug>   # equals the branch name minus `features/`
title: <one line naming the feature>
status: under_review   # under_review | objection_raised | agreed | validated | blocked
created: <YYYY-MM-DD>
# mode: light          # uncomment for work that does not touch contracts/ (no specs, no negotiation)
---

# Feature:

## 1. Summary
Describe **what** the feature does and **why** it is needed. Focus on user-facing behavior and business value, not implementation details.

Example: "This feature simulates a digital camera trigger (button press) and storage logic (writing mock JPEG data to an SD card) for an ESP32-S3-based Proof of Concept (PoC). The goal is to validate hardware interactions (GPIO, storage) and file storage logic using Wokwi for simulation."

## 2. Shared Contract (firmware ↔ app)
The single source of truth for what the ESP32 and the UI exchange. Describe **what** is exchanged, not **how** it is implemented.

### Hardware
- List the hardware components involved (e.g., "Push-button trigger for capturing images").
- Do NOT specify GPIO pins, memory types, or other low-level details — those belong in `esp32_spec.md`.

### Transport
- Protocol: BLE GATT / HTTP / N/A
- Direction: device→app / app→device / bidirectional
- Cadence / trigger: on-change / periodic / on-demand

### Data Schema
- Describe the data formats and naming conventions (e.g., "File Naming: Timestamp-based (e.g., `/IMG_YYYYMMDD_HHMMSS.jpg`)").
- Do NOT specify memory types, struct layouts, or serialization details — those belong in `esp32_spec.md`.

### Behavior
- Describe **what** the system does in response to events (e.g., "Button Press Detection: Reliable detection with debouncing").
- Describe error handling requirements (e.g., "Error Handling: Graceful handling of storage failures and logging").
- Do NOT specify implementation details (e.g., debounce algorithms, retry logic) — those belong in `esp32_spec.md`.

## 3. Verdict
- **ESP32**: Feasible / Not feasible (with rationale). Refer to `esp32_spec.md` for technical validation.
- **UI**: Feasible / Not feasible / N/A. Refer to `ui_spec.md` for technical validation.

## 4. Acceptance Criteria
- [ ] List the user-facing behaviors that must work (e.g., "Button press detection with debouncing works reliably").
- [ ] Do NOT list implementation details (e.g., "GPIO 4 configured with INPUT_PULLUP") — those belong in `esp32_spec.md`.

## 5. Open Questions
- List any unresolved points or refer to `esp32_spec.md` / `ui_spec.md` for technical decisions.
