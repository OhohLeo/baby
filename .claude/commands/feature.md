---
description: Drive a feature through the blackboard workflow (new | status | negotiate | implement | e2e | commit | resume)
argument-hint: <step> [feature-name] [--light]
---

Run step `$ARGUMENTS` of the blackboard feature workflow.

**Resolve the feature name** from the second argument; if it is absent, derive it from the current branch (`git branch --show-current`, minus the `features/` prefix). If neither yields a name and the step is not `new`, stop and ask.

**Enter the feature's worktree.** Except for `new` (which creates it) and `status`/`worktree` (which do not need it): if `./worktree.sh path <name>` prints a path and the session is not already there, switch into it with `EnterWorktree` before doing anything else. Each feature lives in its own worktree, so the step must run where its code is.

**Dispatch on the step:**

| Step | Action |
|---|---|
| `new` | Invoke the `feature-new` skill. With `--light`, take its light-mode path. |
| `status` | Run `./features.sh status <name>` and report the output. No skill, no agent. |
| `negotiate` | Invoke the `feature-negotiate` skill. |
| `implement` | Invoke the `feature-implement` skill. |
| `e2e` | Invoke the `feature-e2e` skill. |
| `commit` | Invoke the `feature-commit` skill. |
| `resume` | Invoke the `feature-resume` skill. |
| `worktree` | Pass the rest through to `./worktree.sh` (`create`, `list`, `remove`, `prune`). |

Anything else: list the steps above and stop.

Act as the `orchestrator` agent throughout — you own `feature.md` and the judging, the domain agents own their own files. `AGENTS.md` has the workflow, the status state machine and the ownership rules; `./features.sh check` is what enforces them.
