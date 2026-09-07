---
name: feature-new
description: Step `new` of the baby blackboard feature workflow — create the feature branch, scaffold feature.md, and kick off the ESP32/UI spec review. Invoked by /feature new; not for general branch or file creation.
---
# Feature — new

Read `AGENTS.md` first: workflow, status state machine, ownership and branch naming live there. This skill is the sequence, not the rules.

## Workflow
1. **Name.** `./features.sh new-id` prints the `<YYYY-MM-DD-HHmm>-<8hex>` prefix. Append `-<slug>` — a few kebab-case words naming what the feature targets, not a sentence. That full string is the feature name; the branch is `features/<feature-name>`.
2. **Worktree, before creating any file.** `./worktree.sh create <feature-name>` creates the branch in its own worktree under `.claude/worktrees/<feature-name>`, provisioned (`.env` linked, `node_modules` hardlinked, host ports shifted) and prints its path. Switch the session into it with `EnterWorktree` on that path — everything below happens there, and the main checkout stays on `main` so another feature can run in parallel.
3. **Scaffold what the orchestrator owns.** Create `features/<feature-name>/` and write `feature.md` there, using `features/templates/feature.md` for structure. Fill `id` (= the feature name), `title`, `created`, `status: under_review`.
   Do **not** create the spec files or `negotiation.log` here — the domain agents author their own specs in step 5, and the log belongs to the implementation phase.
4. **Draft the contract.** Delegate to the `feature` subagent to write §2 *Shared Contract*. If it needs new or changed definitions under `contracts/`, edit them and lint before going further — an unvalidated contract poisons both reviews:
   ```bash
   yarn workspace iot-contracts run validate-all
   ```
5. **Domain review, in parallel.** Delegate to the `esp32` and `ui` subagents. Each authors its own spec from `feature.md` + `contracts/`, fills §1 *Verdict*, and leaves §4 *Implementation Plan* / §5 *Commit Plan* as empty placeholders until agreement. Each raises, as §2 objections in **its own** spec:
   - **incompatibilities** — the device emits a type/unit/cadence the app cannot consume, or the app expects a field the firmware will not provide;
   - **implementation questions** — anything `feature.md` leaves underspecified enough to block a concrete plan.
6. **Validate and hand over.** `./features.sh check` must pass. If any objection is open, continue with `/feature negotiate`.

## Light mode (`--light`)
For work that does not touch the shared contract: create the branch and `feature.md` only, with `mode: light` in the frontmatter, and skip steps 4–5. It still gets its own worktree — parallel work is exactly what the short path is for. `under_review → validated` directly, once the repo gates are green. `features.sh check` fails a light feature whose diff touches `contracts/` — if that happens, drop `mode: light`, add the two specs and run the full cycle.
