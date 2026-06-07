# baby — IoT monorepo

Shared rules and context for **all** agents. This file is global context — it is *not* an agent
persona. Personas live in `.opencode/agents/` (`main`, `feature`, `esp32`, `ui`).

## Repository map
- `esp32-s3/` — ESP32-S3 firmware (PlatformIO + Arduino framework, Wokwi simulator). Has its own `AGENTS.md`.
- `ui/` — Expo / React Native app (TypeScript, expo-router). Has its own `AGENTS.md`.
- `.opencode/` — `agents/` and `skills/` for the orchestrator.
- `templates/` — blackboard blueprints, copied to the repo root when a feature starts.
- `scripts/` — helper/CI scripts. `.gitea/` — Gitea Actions CI.

## Feature workflow (blackboard negotiation)
Each feature lives on its own branch and is coordinated through files at the repo root:
- `feature.md` — the proposed shared firmware↔app contract (owned by `main` / `feature`).
- `esp32_spec.md` / `ui_spec.md` — domain reviews & objections (owned by `esp32` / `ui`).
- `negotiation.log` — append-only audit trail (owned by `main`).

Flow: `@main` runs **new-feature** → `@feature` drafts the contract → `@esp32` and `@ui` review
→ `@main` runs **negotiate-feature** to resolve or escalate → **validate-feature** →
**implement-feature**. Use **resume-blocked** after a human (HITL) unblocks a deadlock.

## Status state machine (single source of truth)
`feature.md` and each `*_spec.md` carry a `status:` field in their frontmatter:

```
    under_review ──► objection_raised ──► under_review ...  (loop)
         │                                      │
         └──────────────► agreed ◄──────────────┘
                            │
                            ▼
                        validated      (feature.md only, set by validate-feature)
```

- `blocked` — set by `main` when a conflict is escalated to HITL after 3 rounds.
- Only `main` may set `validated`, and only when both specs are `agreed` with `objection_count: 0`.

## Conventions
- **Branch names:** `features/<YYYY-MM-DD-HH:mm>-<4char>-<slug>` (e.g., `features/2026-06-06-14:30-ab12-temp-monitor`). CI validates only branches matching this pattern.
  - `<YYYY-MM-DD>` and `<HH:mm>` reflect the branch creation time in the local timezone.
  - `<4char>` is a 4-character alphanumeric code (e.g., `ab12`).
  - `<slug>` is a hyphenated description (e.g., `temp-monitor`).
- **Ownership:** each subagent writes **only** its own file — `esp32`→`esp32_spec.md`, `ui`→`ui_spec.md`; `main`/`feature` own `feature.md`; `main` owns `negotiation.log`.
- **Objection format:** defined in `templates/esp32_spec.md` — `Field / Issue / Proposal / Location / Status`.
