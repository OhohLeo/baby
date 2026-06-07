# baby

`baby` is an open-source platform for developing IoT features that span an **ESP32-S3 firmware**
and an **Expo / React Native app** in a single monorepo. An [OpenCode](https://opencode.ai)
orchestrator coordinates the two sides so the shared firmware↔app data contract is agreed
*before* either side is implemented.

## Why

The hardest part of an IoT feature is the seam between the device and the app: the message
schema, units, ranges, and transport. `baby` makes that seam a first-class artifact. A "Tech
Lead" agent proposes a contract; an ESP32 agent and a UI agent review it against their real
constraints (memory, power, UX, design system); they negotiate to agreement; only then is code
generated. This is a **blackboard negotiation** pattern.

## Repository layout

```
.
├── esp32-s3/        ESP32-S3 firmware — PlatformIO + Arduino, Wokwi simulator
├── ui/              Expo / React Native app — TypeScript, expo-router
├── .opencode/       Orchestrator: agents/ (main, feature, esp32, ui) + skills/
├── templates/       Blackboard blueprints, copied to the repo root per feature
├── scripts/         Helper/CI scripts (validate-feature.sh)
├── .gitea/          Gitea Actions CI
└── AGENTS.md        Shared rules + the Status state machine (read this first)
```

## The feature workflow (blackboard negotiation)

Each feature is developed on its own branch and coordinated through files at the repo root:

| File              | Owner            | Purpose                                   |
|-------------------|------------------|-------------------------------------------|
| `feature.md`      | `main`/`feature` | Proposed shared firmware↔app contract     |
| `esp32_spec.md`   | `esp32`          | Device-side review & objections           |
| `ui_spec.md`      | `ui`             | Frontend review & objections              |
| `negotiation.log` | `main`           | Append-only audit trail                   |

Flow:

```
@main new-feature ─► @feature drafts contract ─► @esp32 + @ui review
        ▲                                              │
        │            @main negotiate-feature  ◄────────┘  (resolve / escalate)
        └──────── loop until both specs `agreed` ───────┐
                                                        ▼
                            validate-feature ─► implement-feature
```

### Status state machine

`feature.md` and each `*_spec.md` carry a `status:` in their frontmatter:

```
under_review ─► objection_raised ─► under_review … (loop)
     │                                   │
     └───────────► agreed ◄──────────────┘
                     │
                     ▼
                 validated     (feature.md only; set by validate-feature)
```

`blocked` is set by `main` when a conflict is escalated to a human (HITL) after 3 rounds.
See [`AGENTS.md`](./AGENTS.md) for the canonical rules.

### Branch naming

`features/feat-<4char>-<slug>` — e.g. `features/feat-ab12-temp-monitor`. CI validates only
branches matching this pattern.

## Prerequisites

1. **PlatformIO** (firmware build)

   ```bash
   curl -fsSL -o get-platformio.py https://raw.githubusercontent.com/platformio/platformio-core-installer/master/get-platformio.py
   python3 get-platformio.py
   export PATH="$HOME/.platformio/penv/bin:$PATH"
   ```

2. **Wokwi CLI** (ESP32-S3 simulator)

   ```bash
   curl -L https://wokwi.com/ci/install.sh | sh
   export PATH="$HOME/bin:$PATH"
   export WOKWI_CLI_TOKEN=...   # from https://wokwi.com/dashboard/ci (see .env.example)
   ```

3. **OpenCode** (the orchestrator)

   ```bash
   curl -fsSL https://opencode.ai/install | bash
   ```

## OpenCode: choose a model / provider

The model is intentionally **not pinned** in `.opencode/opencode.json`, so each contributor
picks their own provider. Authenticate once:

```bash
opencode auth login
```

…and pick a provider (Anthropic, OpenAI, OpenRouter, a local Ollama endpoint, …), or set the
matching key in `.env` (copy `.env.example`). The `@main` negotiation/judge role is
reasoning-heavy, so a strong model is recommended there.

> **Trade-off:** unpinned = flexible but not perfectly reproducible across contributors. To pin
> one, add e.g. `"model": "anthropic/claude-..."` to `opencode.json`, or to an agent's frontmatter.

## Secrets / environment

Copy `.env.example` → `.env` (gitignored) and fill in:

- `WOKWI_CLI_TOKEN` — Wokwi simulation token.
- A provider key (e.g. `ANTHROPIC_API_KEY`) — unless you use `opencode auth login` or a local model.

For CI, add the same as **Gitea repository secrets** (Settings → Actions → Secrets).

## Developing a feature

Feature branches must follow the format:
```
features/<YYYY-MM-DD-HH:mm>-<4char>-<slug>
```
- `<YYYY-MM-DD>`: Branch creation date (local timezone).
- `<HH:mm>`: Branch creation time (local timezone).
- `<4char>`: 4-character alphanumeric code (e.g., `ab12`).
- `<slug>`: Hyphenated description (e.g., `temp-monitor`).

Example: `features/2026-06-06-14:30-ab12-temp-monitor`%  

Validate the blackboard locally at any time:

```bash
bash scripts/validate-feature.sh
```

## CI

`.gitea/workflows/validate-feature.yml` runs on push. On `features/feat-*` branches it executes
`scripts/validate-feature.sh`, which checks the blackboard files exist, contain the required
sections, and that both specs are `agreed` with `objection_count: 0`. Real firmware/UI
build & test (PlatformIO compile, Wokwi simulation, `expo lint`/`tsc`) are planned next steps.

## License

[MIT](./LICENSE).
