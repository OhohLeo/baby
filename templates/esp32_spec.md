---
spec: esp32
status: under_review   # under_review | objection_raised | agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict
<Is the proposed contract feasible on ESP32-S3? Summarise key risks, or "No objections.">

## 2. Active Objections
> One block per objection, format below. While any are open: set `status: objection_raised`
> in the frontmatter and keep `objection_count` equal to the number of open blocks here.

<!-- template — copy per objection:
- Field: `telemetry.frequency`
  Issue: 1000 Hz exceeds safe sampling + RAM budget (≤512 KB per feature).
  Proposal: cap at 100 Hz.
  Location: feature.md §2 Shared Contract
  Status: open
-->

## 3. Resolved Objections
<!-- move a block here (Status: resolved) once feature.md addresses it -->

<!-- When no open objections remain: set frontmatter status: agreed, objection_count: 0 -->
