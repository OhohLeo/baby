---
name: new-feature
description: "Start a new feature: scaffold the blackboard files from templates and kick off ESP32/UI negotiation. Use when the user asks to create or begin a new feature."
---
# New Feature

## Ownership (who writes what)
Each file has a single owner — never let an agent write a file it does not own:
- `feature.md` + `/contracts` — `main` / `@feature` (the shared contract is the source of truth).
- `esp32_spec.md` — `@esp32` only, authored **from** `feature.md`.
- `ui_spec.md` — `@ui` only, authored **from** `feature.md`.
- `negotiation.log` — append-only, used **only during the implementation phase**: while
  implementing, `@esp32` and `@ui` each append the issues they hit (mismatches with the
  contract, blockers, deviations). `main` **reads** it during implementation and, when an issue
  is logged, **halts** the implementing `@esp32` / `@ui` agents, works out a solution (amending
  `feature.md` / `/contracts` or re-opening negotiation as needed), then resumes them. It is
  **not** used during scaffolding or negotiation.

So `main` does **not** pre-create the spec files: it scaffolds only what it owns, then each
domain agent authors its own spec.

## Workflow
1. Ensure you are on a `features/{YYYY-MM-DD-HHmm}-<short-uuid>-<slug>` branch (create it if needed).
   The time is `HHmm` with **no colon** — `:` is not a valid character in a git branch name.
   Generate the `{YYYY-MM-DD-HHmm}-<short-uuid>` prefix with:

   ```
   python3 -c "import datetime, uuid; print(f'{datetime.datetime.now():%Y-%m-%d-%H%M}-{uuid.uuid4().hex[:8]}')"
   ```

   Then append `-<slug>` to form the full branch name. The `<slug>` is a few short, concise,
   kebab-case words that remind what the feature targets (not a full sentence),
   e.g. `features/2026-06-07-1430-a1b2c3d4-temp-monitor`.
2. **`main` scaffolds the blackboard files it owns.** The feature directory name **matches the branch name** — it includes the full `{YYYY-MM-DD-HHmm}-<short-uuid>-<slug>` prefix, not just the slug. Create the directory `features/<branch-name>/` (e.g., `features/2026-06-07-1430-a1b2c3d4-temp-monitor/`) and author `features/<branch-name>/feature.md`, using `features/templates/feature.md` as **inspiration** (read it for structure, then write a fresh file tailored to this feature rather than copying verbatim).

   **`feature.md` contains high-level requirements only** — what the feature does, not how:
   - User-facing behavior (e.g., "device wakes on button press")
   - Data formats and naming conventions (e.g., "photo files named `photo_<N>.jpg`")
   - Error handling requirements (e.g., "log failures, proceed gracefully")
   - Acceptance criteria

   **`feature.md` must NOT contain technical details** — these belong in `esp32_spec.md` / `ui_spec.md`:
   - GPIO pin numbers, memory types, or hardware attributes
   - API function names, code snippets, or execution flow diagrams
   - Baud rates, timeouts, or other low-level constants
   - Implementation-specific details (e.g., RTC memory layout, watchdog handling)

   Do **not** create `esp32_spec.md` / `ui_spec.md` here — those are authored by their owning
   agents in step 5. Do **not** create `negotiation.log` here either — it belongs to the
   implementation phase (see Ownership) and is created/appended only then.
3. Fill `features/<branch-name>/feature.md` frontmatter (`id`, `title`, `created`) and set `status: under_review`.
   The `id` field must match the branch name (e.g., `2026-06-07-1430-a1b2c3d4-temp-monitor`).
4. **`main`/`@feature` define the contract.** Invoke `@feature` to draft §2 *Shared Contract* in
    `features/<branch-name>/feature.md`. If the draft requires new or changed contract definitions, edit the files under
    `/contracts` (HTTP: `contracts/http/openapi.yaml`; BLE: `contracts/ble/gatt-profile.yaml`),
    then **lint them before continuing** (see below). `feature.md` + `/contracts` are now the
    single source of truth both domain agents build against.
5. **Domain agents author their specs from `feature.md`.** Invoke `@esp32` and `@ui` (in
    parallel — they review independently):
    - `@esp32` authors `features/<branch-name>/esp32_spec.md` from `feature.md` + `/contracts`,
      validating device-side feasibility (memory/power/hardware) and the §1 *Verdict*.
    - `@ui` authors `features/<branch-name>/ui_spec.md` from `feature.md` + `/contracts`,
      validating frontend feasibility (UX/performance/design system) and the §1 *Verdict*.

   Each spec includes the §4 *Implementation Plan* and §5 *Commit Plan* headers as empty
   placeholders — the owning agent fills them only once negotiation reaches agreement.
6. **Negotiation phase — reconcile the two specs.** The point of having both specs is to surface
   whether the ESP32 and UI views of the feature are mutually compatible. Each agent reviews the
   *other's* spec against its own and against `feature.md`, and raises, as §2 objections in its
   **own** spec file:
   - **Incompatibilities** — e.g. the device emits a type/unit/cadence the UI cannot consume, or
     the UI expects a field/characteristic the firmware will not provide.
   - **Implementation questions** — anything underspecified in `feature.md` that blocks a concrete
     plan (ranges, error states, triggers, fallback behaviour, ownership of a value).

   While any objection is open, set the spec's `status: objection_raised`. `main` then drives the
   **negotiate-feature** skill: resolve each objection in `feature.md` / `/contracts` (re-lint),
   relay to the agents, and loop until both specs are `agreed` with `objection_count: 0`. This
   skill ends once the initial specs and objections are on the blackboard and the negotiation loop
   has been kicked off. Negotiation state is tracked through the `status` / `objection_count`
   frontmatter fields — **not** `negotiation.log`, which stays untouched until implementation.

## Linting contracts
Any time you create or modify a file under `/contracts`, run the linters and fix every
reported error before moving on — never hand an unvalidated contract to the reviewers:

```
yarn workspace iot-contracts run validate-all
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
