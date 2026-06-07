---
name: implement-spec
description: "Implement a validated feature: generate ESP32 firmware and UI code from the agreed contract. Use only after the feature is validated."
---
# Implement Spec

## Workflow
1. Confirm `feature.md` is `status: validated` (otherwise stop).
2. Implement from the §2 *Shared Contract*:
   - **ESP32** (`esp32-s3/`): device-side interface honouring the contract and hardware constraints.
   - **UI** (`ui/`): components / state honouring the contract.
   - Keep field names, types and units **identical** on both sides — the contract is the single source of truth.
3. Build / test each side (e.g. `pio run` for firmware, `expo lint` / `tsc` for UI).
4. Append an `implemented:` line to `negotiation.log`.

## Constraints
- Only proceed if `status: validated`.
- Follow existing code patterns; add tests where practical.
```
