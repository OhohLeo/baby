---
name: feature-resume
description: Step `resume` of the baby blackboard feature workflow — apply a human resolution to a feature in status blocked and re-open negotiation or implementation. Invoked by /feature resume.
---
# Feature — resume

A feature reaches `blocked` two ways: a major objection during negotiation, or an `issue:` raised during implementation that the orchestrator could not resolve. Both were escalated to the human.

## Workflow
1. Find the blocking item — a major objection in a spec file, or the latest open `issue:` line in `negotiation.log`.
2. Apply the human's resolution to `feature.md`, and to `contracts/` if the contract changed (re-lint: `yarn workspace iot-contracts run validate-all`).
3. Set `feature.md` `status: under_review` to re-open negotiation, or resume implementation from the affected §5 commit — whichever the resolution calls for.
4. Re-delegate to the `esp32` and `ui` subagents.
5. Record it: for an implementation block, append a `resumed:` line to `negotiation.log`; for a negotiation block, the frontmatter status change *is* the record.
6. `./features.sh check` before handing back.

## Human resolution line (implementation phase)
```
[<ISO-8601 timestamp>] hitl resolved: <issue> → <decision> (approver: <name>)
```
