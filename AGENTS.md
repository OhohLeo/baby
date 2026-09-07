# baby — IoT monorepo

Shared rules and context for **all** agents. This file is the canonical source for the feature
workflow, the status state machine, file ownership and branch naming — everything else should
link here rather than restate it. It is global context, *not* an agent persona: personas live in
`.claude/agents/` (`orchestrator`, `feature`, `esp32`, `ui`, `e2e`).

What is written here is checked by `./features.sh check` — run it rather than trusting a reading
of this file.

## Repository map
- `esp32-s3/` — ESP32-S3 firmware (PlatformIO + Arduino framework, Wokwi simulator). Has its own `AGENTS.md`.
- `ui/` — Expo / React Native app (TypeScript, expo-router). Has its own `AGENTS.md` and `CONVENTIONS.md`.
  - `ui/tests/e2e/web/` — Playwright E2E tests for the web app (owned by `e2e`).
  - `ui/tests/e2e/android/` — Maestro E2E flows for the Android app (owned by `e2e`).
- `contracts/` — the machine-readable firmware↔app contract: `http/openapi.yaml`, `ble/gatt-profile.yaml`.
- `features/` — `templates/` holds the blackboard blueprints; each feature gets its own `features/<feature-name>/` directory authored from them when it starts.
- `.claude/` — `agents/` (personas), `skills/` (the workflow steps), `commands/feature.md` (the entry point).
- `features.sh` — id generation, state reporting, and enforcement of everything below.
- `worktree.sh` — one provisioned worktree per feature, under `.claude/worktrees/`.

## Feature workflow (blackboard negotiation)
Each feature lives on its own branch and is coordinated through files under `features/<feature-name>/`:
- `feature.md` — the proposed shared firmware↔app contract (owned by `orchestrator` / `feature`).
- `esp32_spec.md` / `ui_spec.md` — domain reviews & objections (owned by `esp32` / `ui`).
- `negotiation.log` — append-only **implementation-phase** issue log: `esp32` / `ui` append `issue:`
  lines while implementing, `orchestrator` reads them and appends `resolved:` / `implemented:` / `tested:`.
  Negotiation state itself lives in the `status` / `objection_count` frontmatter, not here.

Flow, driven by `/feature <step>`:

```
/feature new ─► feature drafts the contract ─► esp32 + ui review
       ▲                                              │
       │        /feature negotiate  ◄─────────────────┘   (resolve / escalate)
       └──────── loop until both specs `agreed` ──────┐
                                                       ▼
                          /feature implement ─► /feature e2e ─► /feature commit
```

`/feature resume` picks a feature back up after a human unblocks a deadlock.
`/feature status` reports where a feature actually stands.

**Worktrees.** Each feature gets its own git worktree at `.claude/worktrees/<feature-name>`, on
its branch, created by `/feature new` through `./worktree.sh create` — so several features can be
developed at once and the main checkout stays on `main`. The worktree is provisioned (a `.env`
symlink, a hardlinked `node_modules`, shifted docker host ports) because a bare `git worktree add`
cannot build or test. Removal is always explicit: `./worktree.sh remove <feature-name>` refuses to
destroy uncommitted work or commits missing from `main`, and `./worktree.sh prune` clears the ones
already merged.

**Light mode.** Work that does not touch `contracts/` can take `/feature new --light`: the branch
and `feature.md` only, `mode: light` in the frontmatter, no specs and no negotiation —
`under_review → validated` once the repo gates are green. `features.sh check` fails a light
feature whose diff touches `contracts/`; that work needs the full cycle.

## Status state machine (single source of truth)
`feature.md` and each `*_spec.md` carry a `status:` field in their frontmatter:

```
    under_review ──► objection_raised ──► under_review ...  (loop)
         │                                      │
         └──────────────► agreed ◄──────────────┘
                            │
                            ▼
                        validated      (feature.md only, set by the orchestrator)
```

- `blocked` — set by the `orchestrator` when a conflict is escalated to a human after 3 rounds.
- Only the `orchestrator` may set `validated`, and only when both specs are `agreed` with
  `objection_count: 0`. `features.sh check` refuses the transition otherwise.
- The frontmatter is the **only** place the state is written. Spec bodies explain a verdict; they
  never restate its value.

## Conventions
- **Branch names:** `features/<YYYY-MM-DD-HHmm>-<8hex>-<slug>` (e.g., `features/2026-06-07-1430-a1b2c3d4-temp-monitor`). The time is `HHmm` with **no colon** — `:` is not valid in a git branch name.
  - `<YYYY-MM-DD>` and `<HHmm>` reflect the branch creation time in the local timezone.
  - `<8hex>` is an 8-character hex code (the first 8 chars of a uuid4).
  - `<slug>` is a hyphenated description (e.g., `temp-monitor`).
  - Generate the prefix with `./features.sh new-id`. The feature directory name and the `id`
    frontmatter field both equal the branch name minus `features/`.
  - `./features.sh check` validates the name; the pre-commit hook and CI run it for you.
- **Ownership:** each agent writes **only** its own file — `esp32`→`esp32_spec.md`, `ui`→`ui_spec.md`; `orchestrator`/`feature` own `feature.md`. `negotiation.log` is written by `esp32`/`ui` (`issue:` lines) and the `orchestrator` (`resolved:`/`implemented:`/`tested:`) during implementation only.
- **Objection format:** defined in `features/templates/esp32_spec.md` — `Field / Issue / Proposal / Location`.
- **Separation of concerns:**
  - `feature.md` must **only** contain high-level requirements (e.g., "timestamp-based filenames", "non-blocking button press detection").
  - **All technical details** (pinouts, memory constraints, defensive programming, logging levels) belong in `esp32_spec.md` or `ui_spec.md`. `esp32-s3/AGENTS.md` §File Ownership has the full exclusion list.
- **Examples section:** every `esp32_spec.md` and `ui_spec.md` must include an **Examples** section listing relevant examples with descriptions and paths, populated by `esp32` / `ui` during review.
