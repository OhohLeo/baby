---
name: negotiate-spec
description: "Resolve or escalate ESP32/UI objections and re-run the review loop until both specs agree. Use during an active feature negotiation."
---
# Negotiate Spec

## Workflow
1. Read `feature.md`, `esp32_spec.md`, `ui_spec.md`.
2. For each open objection:
   - **Minor** (format / range / optional field): resolve by editing `feature.md`.
   - **Major** (security, hardware or UX infeasibility): escalate to HITL → set `feature.md` `status: blocked`.
3. After edits, set `feature.md` `status: under_review` and re-invoke `@esp32` / `@ui`.
4. Append each action to `negotiation.log`.
5. Stop when both specs are `agreed` (`objection_count: 0`); after 3 rounds without convergence, escalate.

## Conflict resolution
| Conflict type        | Resolution                          |
|----------------------|-------------------------------------|
| Field format / range | Adjust the contract in `feature.md` |
| Missing field        | Add it (optional where possible)    |
| Security / safety    | Escalate to HITL (`status: blocked`)|

## Usage
```
@main negotiate feature: <feature-name>
```
