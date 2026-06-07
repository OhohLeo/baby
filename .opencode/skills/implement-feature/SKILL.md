---
name: implement-feature
description: "Implement a validated feature: generate ESP32 firmware and UI code from the agreed contract. Use only after the feature is validated."
---
# Implement Feature

## Workflow
This skill is **driven by the plans the reviewers already wrote** — it executes the §4
*Implementation Plan* and §5 *Commit Plan* in each spec, rather than improvising from `/contracts`.

All blackboard files live under `features/<feature-name>/`.

1. Confirm `features/<feature-name>/feature.md` is `status: validated` (otherwise stop).
2. **Read the plans**: load `§4 Implementation Plan` and `§5 Commit Plan` from both
   `esp32_spec.md` and `ui_spec.md`. If either spec is missing §4 or §5, **stop** and send the
   feature back to review (`@esp32` / `@ui` must complete them before implementation).
3. **Execute each domain's §5 Commit Plan in listed order, one commit per item**:
   - Implement the work described for that commit in §4, staying contract-exact against
     `/contracts/http/openapi.yaml` and `/contracts/ble/gatt-profile.yaml` (field names, types,
     units, UUIDs, properties — no deviations).
   - ESP32 commits land device-side code (GATT callbacks / HTTP handlers) under `esp32-s3/`;
     UI commits land hooks/services (`ble.ts` / `api.ts`) and screens under `ui/src/`.
   - Firmware characteristics generally land before the UI that consumes them — interleave the
     two §5 lists by that dependency order when one side depends on the other.
4. **Per-commit gate**: build / test the relevant side (`pio run` for firmware,
   `expo lint` / `tsc` for UI), then create the commit with the **`commit-feature`** skill — the
   §5 subject is the intended message (it enforces Conventional Commits + commitlint).
5. `main` appends one `implemented:` line per commit (or a summary line) to
   `features/<feature-name>/negotiation.log`.

## Handling implementation issues (the `negotiation.log` loop)
The plans are agreed, but reality bites: a characteristic that won't fit, an endpoint that behaves
differently than the contract implied, an ambiguity §4 left open. `negotiation.log` is the channel
for this — **it is only written and read during this phase**.

- **`@esp32` / `@ui` (implementing agents)** — when you hit an issue you cannot resolve without
  changing the contract or another domain's work, **do not improvise a deviation**. Append an
  `issue:` line to `negotiation.log` describing the blocker (file/field/contract reference + what
  is wrong) and **pause** your implementation, leaving the tree in a buildable state.
- **`main`** — **watch `negotiation.log` while implementation runs.** On a new `issue:` line:
  1. **Halt** the implementing `@esp32` / `@ui` agents so nothing lands on a stale contract.
  2. Work out a solution: amend `feature.md` / `/contracts` (re-lint) for a small fix, or
     re-open negotiation (**`negotiate-feature`**, or **`resume-blocked`** if it needs HITL) when
     it changes the shared contract. Log the outcome as a `resolved:` line.
  3. **Resume** implementation from the affected §5 commit once the plans/contract agree again.

## Constraints
- Only proceed if `feature.md` is `status: validated` **and** both specs have §4 + §5 filled.
- One commit per §5 item, in order; keep commits atomic.
- Follow existing code patterns; add tests where the plan calls for them.
- **Strict Adherence**: Field names, types, and units must match `/contracts` exactly. No deviations
  — if the contract is wrong, log an `issue:` and let `main` fix it; never silently diverge.
```
