---
name: resume-blocked
description: "Resume a blocked feature after a human (HITL) provides a resolution. Use when a feature is in status blocked."
---
# Resume Blocked

## Workflow
1. Read `negotiation.log` to find the blocking issue and the HITL resolution.
2. Apply the resolution to `feature.md`.
3. Set `feature.md` `status: under_review`.
4. Re-invoke `@esp32` and `@ui`.
5. Append a `resumed:` line to `negotiation.log`.

## HITL resolution format (a line in negotiation.log)
```
[<ISO-8601 timestamp>] hitl resolved: <issue> → <decision> (approver: <name>)
```

## Usage
```
@main resume feature: <feature-name>
```
