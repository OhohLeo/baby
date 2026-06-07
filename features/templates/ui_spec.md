---
spec: ui
status: under_review   # under_review | objection_raised | agreed
objection_count: 0
---

# UI Review

## 1. Verdict
<Is the proposed contract feasible in the Expo/React-Native app? Key risks, or "No objections.">

## 2. Active Objections
> One block per objection, format below. While any are open: set `status: objection_raised`
> in the frontmatter and keep `objection_count` equal to the number of open blocks here.

<!-- template — copy per objection:
- Field: `user.avatar`
  Issue: no `altText`, breaks accessibility / design-system rules.
  Proposal: add `alt_text` (string, ≤128 chars).
  Location: feature.md §2 Shared Contract
  Status: open
-->

## 3. Resolved Objections
<!-- move a block here (Status: resolved) once feature.md addresses it -->

<!-- When no open objections remain: set frontmatter status: agreed, objection_count: 0 -->

## 4. Implementation Plan
> Filled by `@ui` once §2 objections are resolved, before setting `status: agreed`.
> Describe the frontend work concretely so it can be executed without re-deriving it.
> Respect the constraints: no breaking changes to existing flows, ≤500 ms latency, design system.

- Files / modules: <which files in `ui/src/` get created or changed>
- Data layer: <hooks/services — `ble.ts` / `api.ts` — and the typed calls to add>
- UI surface: <screens/components, React Native Paper / design-system pieces, navigation>
- State & UX: <loading/error/empty states, latency budget ≤500 ms>
- Tests: <Jest specs + BLE/HTTP mocks to add>

<!-- example:
- Files: ui/src/services/ble.ts (add reader), ui/src/app/device-info.tsx (new screen).
- Data: subscribeDeviceInfo() reads chars 0x2A26/0x2A27 via the BLE service.
- UI: centered RN Paper Card with Firmware / Hardware revision rows.
- Tests: device-info.test.tsx with ble-mock-service returning sample revisions.
-->

## 5. Commit Plan
> Ordered list of the commits `implement-feature` should produce, each a Conventional Commit
> subject (≤50 chars) plus one sentence on what it contains. Keep commits atomic.

<!-- example:
1. `feat(ble): read firmware & hardware revisions` — add subscribeDeviceInfo() to ble.ts.
2. `feat(ui): add device info screen` — centered RN Paper card rendering both revisions.
3. `test(ui): cover device info screen` — Jest test with mocked BLE revisions.
-->
