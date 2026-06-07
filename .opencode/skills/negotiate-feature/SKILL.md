---
name: negotiate-feature
description: "Resolve or escalate ESP32/UI objections and re-run the review loop until both specs agree. Use during an active feature negotiation."
---
# Negotiate Feature

All blackboard files live under `features/<feature-name>/`.

## Workflow
1. Read `features/<feature-name>/feature.md`, `esp32_spec.md`, `ui_spec.md`, and `/contracts` (HTTP/BLE schemas).
2. For each open objection:
   - **Minor** (format / range / optional field): resolve by editing `feature.md` to align with `/contracts`.
   - **Major** (security, hardware, UX infeasibility, or contract violations): escalate to HITL → set `feature.md` `status: blocked`.
3. **Contract Alignment**:
   - Ensure `feature.md` §2 references `/contracts` (e.g., UUIDs, field names, types).
   - Reject proposals violating `/contracts` (e.g., unsupported BLE properties, incorrect HTTP response types).
4. After edits, set `feature.md` `status: under_review` and re-invoke `@esp32` / `@ui`.
5. Stop when both specs are `agreed` (`objection_count: 0`); after 3 rounds without convergence, escalate.

Negotiation state is tracked through the `status` / `objection_count` frontmatter fields — **not**
`negotiation.log`, which stays untouched until implementation.

## Conflict Resolution
| Conflict Type               | Resolution                          |
|-----------------------------|-------------------------------------|
| Field format / range        | Adjust `feature.md` to match `/contracts` |
| Missing field               | Add it (optional where possible)    |
| Unsupported BLE property    | Escalate to HITL (`status: blocked`)|
| Incorrect HTTP endpoint     | Adjust `feature.md` to match OpenAPI |
| Security / safety           | Escalate to HITL (`status: blocked`)|

## Usage
```
@main negotiate feature: <feature-name>
```
