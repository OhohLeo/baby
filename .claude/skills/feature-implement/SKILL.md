---
name: feature-implement
description: Step `implement` of the baby blackboard feature workflow — execute the agreed §4/§5 plans as one commit per item, with unit tests, and run the negotiation.log issue loop. Invoked by /feature implement.
---
# Feature — implement

This step is **driven by the plans the reviewers already wrote** — it executes §4 *Implementation Plan* and §5 *Commit Plan* from each spec, not an improvisation from `contracts/`.

## Workflow
1. `feature.md` must be `status: validated` (`./features.sh check`), and both specs must have §4 and §5 filled. If either is missing, stop and send the feature back to review.
2. **Execute each domain's §5 in listed order, one commit per item.** Stay contract-exact against `contracts/http/openapi.yaml` and `contracts/ble/gatt-profile.yaml` — field names, types, units, UUIDs, properties, no deviations. Firmware characteristics generally land before the app code that consumes them; interleave the two §5 lists by that dependency.
3. **Tests are part of the commit, not a later step.** Each §5 item ships with the tests its plan calls for:
   - firmware → Unity specs under `esp32-s3/tests/unit/`, run with `cd esp32-s3 && ./test.sh unit`;
   - app → jest specs in a `__tests__/` directory colocated with the code under test, run with `cd ui && yarn test`.
   Write them hostile, not just happy-path: BLE disconnect mid-payload, MTU/payload overflow, malformed JSON, range boundaries, low battery, camera failure, Wi-Fi drop mid-transfer. Every assertion ties back to `contracts/`; a green suite that has drifted from the contract is a bug, not a pass.
4. **Per-commit gate**, then commit through the `feature-commit` skill (the §5 subject is the intended message): `cd esp32-s3 && ./test.sh lint && ./test.sh unit` for firmware, `cd ui && yarn run check && yarn test` for the app, `yarn workspace iot-contracts run validate-all` if `contracts/` moved.
5. Append one `implemented:` line per commit to `negotiation.log`.

## When reality bites — the `negotiation.log` loop
The plans are agreed, but a characteristic will not fit, an endpoint behaves unlike the contract implied, §4 left an ambiguity. This is the one phase where `negotiation.log` is read and written.

- **Implementing agent** — do not improvise a deviation. Append an `issue:` line (file/field/contract reference + what is wrong), leave the tree buildable, and pause.
- **Orchestrator** — watch the log. On a new `issue:`: halt the implementing agents so nothing lands on a stale contract; fix it (amend `feature.md` / `contracts/` and re-lint for a small change, or re-open negotiation via `/feature negotiate`, or `/feature resume` if it needs the human); append a `resolved:` line; resume from the affected §5 commit.

## Constraints
- One commit per §5 item, in order, atomic.
- Follow the patterns already in the surrounding code.
- If the contract is wrong, log an `issue:` and let the orchestrator fix it — never silently diverge.
