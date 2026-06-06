---
name: new-feature
description: "Start a new feature: scaffold the blackboard files from templates and kick off ESP32/UI negotiation. Use when the user asks to create or begin a new feature."
---
# New Feature

## Workflow
1. Ensure you are on a `features/feat-<4char>-<slug>` branch (create it if needed).
2. Copy the blackboard blueprints to the repo root:
   - `templates/feature.md`       → `feature.md`
   - `templates/esp32_spec.md`    → `esp32_spec.md`
   - `templates/ui_spec.md`       → `ui_spec.md`
   - `templates/negotiation.log`  → `negotiation.log`
3. Fill `feature.md` frontmatter (`id`, `title`, `created`) and set `status: under_review`.
4. Invoke `@feature` to draft §2 *Shared Contract*.
5. Invoke `@esp32` and `@ui` to review.
6. Append a `created:` line to `negotiation.log`.

## Usage
```
@main new feature: <feature-name>
```
