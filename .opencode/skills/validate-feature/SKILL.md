---
name: validate-feature
description: "Validate an agreed feature's blackboard files structurally, then mark it validated. Use once both ESP32 and UI specs are agreed."
---
# Validate Feature

## Workflow
1. Confirm `esp32_spec.md` and `ui_spec.md` are both `status: agreed` with `objection_count: 0`.
2. Run the structural check:
   ```bash
   ./scripts/validate-feature.sh
   ```
   It verifies the blackboard files exist, contain the required sections (including each spec's
   §4 *Implementation Plan* and §5 *Commit Plan*), and that all statuses / objection counts are
   consistent. The contract is prose, so there is **no** JSON-Schema/ajv step yet.
3. If it passes, set `feature.md` `status: validated` and append a `validated:` line to `negotiation.log`.
4. If it fails, return to **negotiate-feature**.

## Usage
```
@main validate feature: <feature-name>
```
