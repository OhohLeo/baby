---
name: new-feature
description: "Start a new feature: scaffold the blackboard files from templates and kick off ESP32/UI negotiation. Use when the user asks to create or begin a new feature."
---
# New Feature

## Workflow
1. Ensure you are on a `features/{YYYY-MM-DD-HHhmm}-<short-uuid>-<slug>` branch (create it if needed).
   Generate the `{YYYY-MM-DD-HHhmm}-<short-uuid>` prefix with:

   ```
   python3 -c "import datetime, uuid; print(f'{datetime.datetime.now():%Y-%m-%d-%H:%M}-{uuid.uuid4().hex[:8]}')"
   ```

   Then append `-<slug>` to form the full branch name. The `<slug>` is a few short, concise,
   kebab-case words that remind what the feature targets (not a full sentence),
   e.g. `features/2026-06-07-14:30-a1b2c3d4-temp-monitor`.
2. Create a new feature directory `features/<feature-name>/` (where `<feature-name>` is the
   kebab-cased slug). Use the blueprints in `features/templates/` as **inspiration** — read
   them to understand the expected structure, then author fresh files tailored to this
   feature rather than copying them verbatim:
   - `features/<feature-name>/feature.md`       (inspired by `features/templates/feature.md`)
   - `features/<feature-name>/esp32_spec.md`    (inspired by `features/templates/esp32_spec.md`)
   - `features/<feature-name>/ui_spec.md`       (inspired by `features/templates/ui_spec.md`)
   - `features/<feature-name>/negotiation.log`  (inspired by `features/templates/negotiation.log`)

   Each spec file must include the §4 *Implementation Plan* and §5 *Commit Plan* headers as
   empty placeholders — `@esp32` / `@ui` fill them once review reaches agreement (see step 6).
3. Fill `features/<feature-name>/feature.md` frontmatter (`id`, `title`, `created`) and set `status: under_review`.
4. Invoke `@feature` to draft §2 *Shared Contract*.
5. If the draft requires new or changed contract definitions, edit the files under
   `/contracts` (HTTP: `contracts/http/openapi.yaml`; BLE: `contracts/ble/gatt-profile.yaml`),
   then **lint them before continuing** (see below).
6. Invoke `@esp32` and `@ui` to review.
7. Append a `created:` line to `features/<feature-name>/negotiation.log`.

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
`<feature-name>` is the human-readable name of the feature; its kebab-cased form becomes the
`<slug>` used in the branch name (step 1).
