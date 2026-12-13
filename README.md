# baby

`baby` is an open-source platform for developing IoT features that span an **ESP32-S3 firmware**
and an **Expo / React Native app** in a single monorepo. A [Claude Code](https://claude.com/claude-code)
orchestrator coordinates the two sides so the shared firmware↔app data contract is agreed
*before* either side is implemented.

## Why

The hardest part of an IoT feature is the seam between the device and the app: the message
schema, units, ranges, and transport. `baby` makes that seam a first-class artifact. A tech-lead
agent proposes a contract; an ESP32 agent and a UI agent review it against their real constraints
(memory, power, UX, design system); they negotiate to agreement; only then is code generated.
This is a **blackboard negotiation** pattern.

## Repository layout

```
.
├── esp32-s3/        ESP32-S3 firmware — PlatformIO + Arduino, Wokwi simulator
├── ui/              Expo / React Native app — TypeScript, expo-router
├── contracts/       The firmware↔app contract — OpenAPI (HTTP) + GATT profile (BLE)
├── features/        templates/ blueprints; one features/<feature-name>/ dir per feature
├── .claude/         Orchestrator: agents/, skills/, commands/feature.md
├── features.sh      Feature ids, state reporting, and enforcement of the workflow
├── worktree.sh      One provisioned git worktree per feature (.claude/worktrees/)
└── AGENTS.md        Shared rules + the Status state machine (read this first)
```

## The feature workflow (blackboard negotiation)

Each feature is developed on its own branch and coordinated through files under
`features/<feature-name>/`:

| File              | Owner                         | Purpose                                        |
|-------------------|-------------------------------|------------------------------------------------|
| `feature.md`      | `orchestrator`/`feature`      | Proposed shared firmware↔app contract          |
| `esp32_spec.md`   | `esp32`                       | Device-side review & objections                |
| `ui_spec.md`      | `ui`                          | Frontend review & objections                   |
| `negotiation.log` | `esp32`/`ui`/`orchestrator`   | Append-only **implementation-phase** issue log |

One command drives the whole cycle:

```
/feature new [--light]   scaffold the branch + feature.md, kick off both reviews
/feature status          where the feature actually stands
/feature negotiate       resolve or escalate objections until both specs agree
/feature implement       execute the agreed §4/§5 plans, one commit per item, with tests
/feature e2e             full-stack validation against a Prism mock of contracts/
/feature commit          Conventional Commits message that passes commitlint
/feature resume          pick a blocked feature back up after a human decides
/feature worktree …      create | list | remove | prune the per-feature worktrees
```

Each feature is developed in **its own worktree** under `.claude/worktrees/<feature-name>`, created
and provisioned by `/feature new` (a `.env` symlink, a hardlinked `node_modules` — no 5 GB reinstall
— and shifted docker host ports so two worktrees can run at once). The main checkout stays on `main`.

`--light` is the short path for work that does not touch `contracts/`: branch and `feature.md`
only, no specs, no negotiation.

The status state machine, the branch-name format and the ownership rules are documented **once**,
in [`AGENTS.md`](./AGENTS.md), and enforced by `./features.sh check` — which the pre-commit hook
and CI both run.

## Build and deploy

From the repository root or from `esp32-s3/`:

```bash
./build.sh --platform dev                 # Freenove, OV2640 by default
./build.sh --platform dev --camera OV3660 --deploy
./build.sh --platform poc --deploy        # Waveshare OV5640
./build.sh --platform poc --camera OV3660 --deploy  # Waveshare OV3660
./build.sh --platform wokwi               # simulator firmware
```

`--deploy` flashes the selected firmware when a board is connected; use
`--port /dev/ttyACM0` to select it explicitly. With Wokwi it builds only,
prints that flashing is skipped, and does not start a simulation.
POC supports OV5640 (default) or OV3660; `--camera` selects OV2640/OV3660/OV5640 on Dev.
The platform and camera are validated before compiling.

At the root, `--platform` targets ESP32 only; the explicit form
`./build.sh esp32-s3 --platform poc --deploy` also works.
A bare root `./build.sh` still builds both UI and Dev firmware.
`esp32-s3/deploy.sh` delegates to the same implementation.
Old positional environment names remain compatibility aliases.
See [POC wiring](esp32-s3/POC_WIRING.md) for hardware connections.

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

3. **Claude Code** (the orchestrator)

   ```bash
   npm install -g @anthropic-ai/claude-code
   ```

   The repo ships `.claude/` (agents, skills, the `/feature` command) and `.mcp.json`. The two MCP
   servers are resolved from `PATH`, so make sure `~/.maestro/bin` (Maestro, for Android E2E) and
   `~/.platformio/penv/bin` (`ble_mcp`, for BLE work) are on it.

4. **Git hooks**

   ```bash
   git config core.hooksPath .githooks
   ```

## Secrets / environment

Copy `.env.example` → `.env` (gitignored) and fill in `WOKWI_CLI_TOKEN` (Wokwi simulation token).

## Developing a feature

```bash
./features.sh new-id          # prints the <YYYY-MM-DD-HHmm>-<8hex> branch prefix
```

Append a kebab-case slug to get the feature name, then run `/feature new` — it creates the branch,
its worktree and the blackboard files. The naming rules live in
[`AGENTS.md`](./AGENTS.md#conventions); `./features.sh check` validates them.

```bash
./worktree.sh list                    # what is in flight, and whether it is clean
./worktree.sh remove <feature-name>   # refuses on uncommitted or unmerged work
./worktree.sh prune                   # drop the worktrees already merged into main
```

## CI

GitLab CI runs on push, path-scoped: `esp32:build|lint|test` (PlatformIO compile, lint, Wokwi
simulation), `ui:check|test` (`yarn run check`, jest), and `features:check` (the blackboard state
machine).

## License

[MIT](./LICENSE).
