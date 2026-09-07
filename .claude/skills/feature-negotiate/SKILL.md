---
name: feature-negotiate
description: Step `negotiate` of the baby blackboard feature workflow — resolve or escalate ESP32/UI objections and re-run the review loop until both specs agree. Invoked by /feature negotiate.
---
# Feature — negotiate

Read `AGENTS.md` for the state machine. Negotiation state lives in the `status` / `objection_count` frontmatter — **not** in `negotiation.log`, which stays untouched until implementation.

## Workflow
1. Read `feature.md`, `esp32_spec.md`, `ui_spec.md` and `contracts/`.
2. For each open objection:
   - **minor** (format, range, optional field) → resolve by editing `feature.md` to align with `contracts/`;
   - **major** (security, hardware or UX infeasibility, contract violation) → escalate to the human and set `feature.md` `status: blocked`.
3. Keep §2 of `feature.md` referencing `contracts/` by name (endpoint, characteristic, field, unit). Reject anything that violates it — an unsupported BLE property, a response type the OpenAPI doc does not describe.
4. After edits, re-lint (`yarn workspace iot-contracts run validate-all`), set `feature.md` `status: under_review`, and re-delegate to the `esp32` and `ui` subagents.
5. Stop when both specs are `agreed` with `objection_count: 0`; after 3 rounds without convergence, escalate (`blocked`).
6. `./features.sh check` before handing back — it refuses `validated` unless both specs actually agree.

## Conflict resolution
| Conflict | Resolution |
|---|---|
| Field format / range | Adjust `feature.md` to match `contracts/` |
| Missing field | Add it, optional where possible |
| Unsupported BLE property | Escalate to the human (`blocked`) |
| Incorrect HTTP endpoint | Adjust `feature.md` to match the OpenAPI doc |
| Security / safety | Escalate to the human (`blocked`) |
