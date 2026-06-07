# baby — IoT monorepo

Shared rules and context for **all** agents. This file is global context — it is *not* an agent
persona. Personas live in `.opencode/agents/` (`main`, `feature`, `esp32`, `ui`).

## Repository map
- `esp32-s3/` — ESP32-S3 firmware (PlatformIO + Arduino framework, Wokwi simulator). Has its own `AGENTS.md`.
- `ui/` — Expo / React Native app (TypeScript, expo-router). Has its own `AGENTS.md`.
- `.opencode/` — `agents/` and `skills/` for the orchestrator.
- `features/` — `templates/` holds the blackboard blueprints; each feature gets its own `features/<feature-name>/` directory authored from them when it starts.
- `scripts/` — helper/CI scripts. `.gitea/` — Gitea Actions CI.

## Feature workflow (blackboard negotiation)
Each feature lives on its own branch and is coordinated through files under `features/<feature-name>/`:
- `feature.md` — the proposed shared firmware↔app contract (owned by `main` / `feature`).
- `esp32_spec.md` / `ui_spec.md` — domain reviews & objections (owned by `esp32` / `ui`).
- `negotiation.log` — append-only **implementation-phase** issue log: `esp32` / `ui` append `issue:`
  lines while implementing, `main` reads them and appends `resolved:` / `implemented:` / `tested:`.
  Negotiation state itself lives in the `status` / `objection_count` frontmatter, not here.

Flow: `@main` runs **new-feature** → `@feature` drafts the contract → `@esp32` and `@ui` review
→ `@main` runs **negotiate-feature** to resolve or escalate → **implement-feature**.
Use **resume-blocked** after a human (HITL) unblocks a deadlock.

## Status state machine (single source of truth)
`feature.md` and each `*_spec.md` carry a `status:` field in their frontmatter:

```
    under_review ──► objection_raised ──► under_review ...  (loop)
         │                                      │
         └──────────────► agreed ◄──────────────┘
                            │
                            ▼
                        validated      (feature.md only, set by main)
```

- `blocked` — set by `main` when a conflict is escalated to HITL after 3 rounds.
- Only `main` may set `validated`, and only when both specs are `agreed` with `objection_count: 0`.

## Conventions
- **Branch names:** `features/<YYYY-MM-DD-HHmm>-<8hex>-<slug>` (e.g., `features/2026-06-07-1430-a1b2c3d4-temp-monitor`). CI validates only branches matching this pattern. The time is `HHmm` with **no colon** — `:` is not valid in a git branch name.
  - `<YYYY-MM-DD>` and `<HHmm>` reflect the branch creation time in the local timezone.
  - `<8hex>` is an 8-character hex code (e.g., `a1b2c3d4`, the first 8 chars of a uuid4).
  - `<slug>` is a hyphenated description (e.g., `temp-monitor`).
- **Ownership:** each subagent writes **only** its own file — `esp32`→`esp32_spec.md`, `ui`→`ui_spec.md`; `main`/`feature` own `feature.md`. `negotiation.log` is written by `esp32`/`ui` (`issue:` lines) and `main` (`resolved:`/`implemented:`) during implementation only.
- **Objection format:** defined in `templates/esp32_spec.md` — `Field / Issue / Proposal / Location / Status`.
