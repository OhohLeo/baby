---
name: new-feature
description: "Start a new feature: scaffold the blackboard files from templates and kick off ESP32/UI negotiation. Use when the user asks to create or begin a new feature."
---
# New Feature

## Workflow
1. Ensure you are on a `features/feat-<4char>-<slug>` branch (create it if needed).
2. Copy the blackboard blueprints to the repo root:
   - `templates/feature.md`       → `feature.md`
   - `templates/esp32_spec.md`    → `esp32_spec.md`
   - `templates/ui_spec.md`       → `ui_spec.md`
   - `templates/negotiation.log`  → `negotiation.log`
3. Fill `feature.md` frontmatter (`id`, `title`, `created`) and set `status: under_review`.
4. Invoke `@feature` to draft §2 *Shared Contract*.
5. If the draft requires new or changed contract definitions, edit the files under
   `/contracts` (HTTP: `contracts/http/openapi.yaml`; BLE: `contracts/ble/gatt-profile.yaml`),
   then **lint them before continuing** (see below).
6. Invoke `@esp32` and `@ui` to review.
7. Append a `created:` line to `negotiation.log`.

## Linting contracts
Any time you create or modify a file under `/contracts`, run the linters and fix every
reported error before moving on — never hand an unvalidated contract to the reviewers:

```
npm --prefix contracts run validate-all
```

This runs Spectral on the OpenAPI doc (`lint:http`) and ajv/JSON-Schema on the BLE GATT
profile (`lint:ble`). The same check runs in the `pre-commit` hook, so a contract that
fails here cannot be committed anyway — catching it now keeps the negotiation loop clean.

## Usage
```
@main new feature: <feature-name>
```
