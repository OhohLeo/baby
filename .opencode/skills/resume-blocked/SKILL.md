---
name: resume-blocked
description: "Resume a blocked feature after a human (HITL) provides a resolution. Use when a feature is in status blocked."
---
# Resume Blocked

All blackboard files live under `features/<feature-name>/`.

A feature reaches `blocked` two ways: a major objection during **negotiation**, or an unresolved
`issue:` raised by `@esp32`/`@ui` during **implementation**. In both cases `main` escalated to HITL.

## Workflow
1. Find the blocking item: a major objection in the spec files, or the latest open `issue:` line in
   `negotiation.log` (implementation-phase blocks).
2. Apply the HITL resolution to `feature.md` (and `/contracts` if it changed — re-lint).
3. Set `feature.md` `status: under_review` (re-open negotiation) or resume implementation, as fits
   the resolution.
4. Re-invoke `@esp32` and `@ui`.
5. Record the outcome: for an implementation block, append a `resumed:` line to `negotiation.log`;
   for a negotiation block, the frontmatter status change is the record.

## HITL resolution format (a line in negotiation.log, implementation phase)
```
[<ISO-8601 timestamp>] hitl resolved: <issue> → <decision> (approver: <name>)
```

## Usage
```
@main resume feature: <feature-name>
```
