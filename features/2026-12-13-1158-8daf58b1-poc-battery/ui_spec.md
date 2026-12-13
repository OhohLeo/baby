---
id: 2026-12-13-1158-8daf58b1-poc-battery
title: PoC battery monitoring and charging indication
spec: ui
status: agreed
objection_count: 0
---

# UI Review

## 1. Verdict

The additive HTTP snapshot and compact canonical BLE/SSE token
fit the existing exclusive-transport sessions without a new dependency or route.
The app must preserve the difference between an estimate, unavailable data and
unsupported hardware. Battery capability failures must remain local to the
battery surface and must not trigger transport fallback or connection errors.

Reviewed against `feature.md`, the approved battery design, and the battery
definitions in `contracts/http/openapi.yaml` and `contracts/ble/gatt-profile.yaml`.

Physical testing subsequently found `CHG_DET` high with USB disconnected. The
app must therefore describe charging/not-charging as estimated and retain valid
voltage/level while direction is unknown. That change is feasible in the shared
validator and localized row. The coordinated contract revision is reviewed
below. Earlier software gates do not establish this revised behaviour; the
correction requires its own parser and presentation regressions.

## 2. Active Objections

None.

## 3. Resolved Objections

- Field: `BatteryStatus.charge_state: unknown` / `BATTERY:...,U`
  Issue: current normative HTTP/BLE rules require both numeric fields null for
  `unknown`. A supported board with valid voltage/level but ambiguous charging
  indication cannot send the intended `BATTERY:3920,72,U`; the current app must
  reject it. Existing C/N labels also imply a certainty no longer supported by
  the physical observations.
  Proposal: allow U/`unknown` with either both valid numbers or both nulls,
  retaining all current numeric ranges and rejecting mixed null/numeric pairs.
  `supported` remains true for U; X/`unsupported` alone is false and always has
  two nulls. Keep C/N/F numeric. Document C/N as charge-state estimates rather than
  proof of USB presence; use the localized labels in §4.3. Apply the same rules
  to HTTP schema validation, BLE comments, feature requirements and app tests.
  Location: `feature.md` §2 Data Schema / Behavior;
  `contracts/http/openapi.yaml` `BatteryStatus.description` and `oneOf`;
  `contracts/ble/gatt-profile.yaml` normative BATTERY block.
  Resolved by: revised HTTP `BatteryStatus.oneOf`, normative BLE BATTERY rules
  and feature Data Schema now permit numeric U or null/null U, preserving the
  paired-value invariant and defining C/N as estimates. The UI correction in
  §5 item 3 is authorized against that revision.

## 4. Implementation Plan

### 4.1 Domain validation and transport parity

- Add `ui/src/utils/battery-status.ts` with the `BatteryStatus` type and two
  entry points: validate an unknown HTTP object; decode a raw `BATTERY` token
  into that same validated shape. The token parser uses the existing first-colon
  `parseStatusToken` helper. Core TypeScript validation suffices; no new library
  or dependency is required.
- Require a boolean `supported`, both numeric keys, and a known `charge_state`.
  Numeric readings are integers: `voltage_mv` 2500..4500 and `level_pct` 0..100.
  `charging`, `not_charging` and `full_estimated` require `supported: true` and
  both numbers. `unknown` requires `supported: true` and either both valid
  numbers or both nulls. Valid values with `unknown` mean charging direction is
  indeterminate, not that voltage/level is unavailable. `unsupported` requires
  `supported: false` and two nulls. Reject mixed numeric/null pairs, missing fields,
  inconsistent combinations, nonfinite/fractional values, strings as JSON
  numbers and invalid ranges. Match the HTTP schema's closed battery object.
- Token format is exactly `BATTERY:<mv>,<pct>,<C|N|F|U|X>`. Unknown numeric
  values are exactly `-1,-1`, only for `U` or `X`; U also accepts two valid
  numbers, while X never does. Thus `BATTERY:3920,72,U` and `BATTERY:-1,-1,U`
  are distinct valid reports. Reject whitespace, extra or
  missing fields, unknown codes, numeric suffixes, decimals and mixed nulls.
  A malformed payload returns no result; it never becomes a valid unknown
  measurement and never replaces an accepted reading.
- Add `GET_BATTERY` and `BATTERY` to `ui/src/constants/ble.ts`; add a small
  `queryBatteryStatus(deviceId)` writer and forward `BATTERY:` through
  `subscribeStatusTokens` in `ui/src/services/ble.ts`. This allowlist is shared
  by native and Web Bluetooth; no second platform parser is introduced.
- Extend `ui/src/utils/status-effects.ts` and
  `ui/src/hooks/use-status-effect-deps.ts` with a stable store action that accepts
  valid battery snapshots. Both `useDeviceBleSession` and `use-device-events`
  already dispatch here. Battery tokens produce neither notification feed items
  nor link-state patches. Keep `STATUS` and `TRANSPORT:` semantics unchanged.
- Add `fetchBatteryStatus` to `ui/src/services/http.ts`, using the existing
  bounded `fetchWithTimeout` helper and runtime validation. Return a local
  unavailable result for HTTP 404, non-success responses, invalid JSON/schema
  or request failures. Do not feed this optional request into connection
  verification, transport switching, HTTP error notifications or the long
  connection retry ladder. A 404 is missing legacy capability, not a valid
  `supported: false` report.

### 4.2 Per-device state, sessions and requests

- Add `ui/src/stores/battery-store.ts` as a typed, non-persisted zustand store
  keyed by device id. Track the last accepted snapshot, receive time, refresh
  state and whether a fresh snapshot has arrived in the current usable session.
  Do not put frequent telemetry in `Device`: `useDevices` persists every device
  patch to AsyncStorage. No battery samples belong in MMKV or remembered device
  records. A restart starts with no current reading.
- Add `ui/src/hooks/use-battery-session.ts` under the always-mounted
  `ui/src/components/DeviceSession.tsx`. Keep event subscriptions established
  before requesting the initial snapshot. Use scalar identity/link/mode
  dependencies so a battery update does not tear down the session.
- Request once when the selected transport becomes usable, and again on
  foreground return. Wi-Fi requires a Wi-Fi connection mode, an IP and
  `wifiState === 'connected'`; BLE requires Bluetooth mode and
  `btState === 'connected'`. A switch in progress is not a usable session.
  Never open BLE to read a Wi-Fi device, probe an unavailable IP, reconnect a
  sleeping device, or start a request from a remembered disconnected entry.
- Firmware publishes changed readings and a snapshot every ten seconds while
  awake; those events provide periodic refresh. Do not send periodic
  `GET_BATTERY` commands solely for telemetry: the command resets inactivity and
  would change existing sleep behaviour. There is one automatic initial request
  per usable session and one manual refresh at a time.
- Share the request operation between session initialization and the manual
  battery refresh control (a small common service/helper may be extracted).
  Bound a request or BLE reply wait to 4 seconds; silence on old BLE firmware
  ends the refresh without marking the connection broken. Ignore failures
  locally. An unavailable refresh preserves the last accepted sample but marks
  it as old; without a sample show unavailable. Explicit valid `unknown` and
  `unsupported` snapshots supersede earlier values.
- Protect asynchronous completion with a session/request generation and sample
  revision. A response from a departed session/device must be ignored, as must
  an initial HTTP response if a newer battery event arrived while it was in
  flight. Clear timers on teardown. No stale request completion may set a
  disconnected device's sample to current.
- On disconnect, sleep or transport hand-off, retain any last accepted sample
  explicitly as old until a valid sample arrives on the new session. Data is
  keyed by id, so selecting another device never displays the previous device's
  sample. While a link still appears connected, consider a sample older than
  20 seconds stale, allowing margin over the ten-second publication cadence.
  Expiry is local UI state and does not trigger connection failure or radio
  activity. Clearing a removed device's entry is preferable where the existing
  removal lifecycle permits it.

### 4.3 Active device presentation and localization

- Add a shared `ui/src/components/battery-status.tsx` row inside the active
  `ui/src/components/DeviceCard.tsx`, preserving its existing address and
  connection icons. No additional screen, navigation route or animation is
  required. A plain Paper `Text` label plus Paper refresh control fit the current
  card. Allow labels to wrap on narrow phones and with larger text.
- Render, for example, `Batterie ≈ 72 % · 3,92 V · Charge probable` and
  `Battery ≈ 72% · 3.92 V · Likely charging`. Convert millivolts only for display and
  format voltage for the active FR/EN locale. Every percentage remains visibly
  estimated. Render `full_estimated` as `Pleine estimée` / `Estimated full`,
  never as confirmed charging completion or confirmed USB presence.
- Map C/`charging` to `Charge probable` / `Likely charging`, and N/
  `not_charging` to `Probablement hors charge` / `Likely not charging`. These names
  describe a firmware estimate of charge state, never detected USB attachment.
  N includes a low charge signal or stable voltage and must not imply that
  voltage is necessarily falling.
- U/`unknown` with numeric values renders, for example,
  `Batterie ≈ 72 % · 3,92 V · État de charge indéterminé` /
  `Battery ≈ 72% · 3.92 V · Charge state undetermined`. Both values remain
  visible. It is a new valid current sample and replaces a previous C/N report;
  do not keep an old charging label or mark it stale solely for being U.
- U with null values, absent legacy capability and no sample render
  `Batterie · Mesure indisponible` / `Battery · Reading unavailable`.
  Separate the localized unavailable label from the U direction label.
  Explicit unsupported hardware stays `Non prise en charge` / `Unsupported`.
  No fake 0%, 100%, hours remaining or physical battery-presence assertion.
- Prefix/suffix a retained offline, old or previous-session sample with
  `Dernière mesure` / `Last reading` and an old-data label. Retain the same
  semantics for screen readers. A loading indicator affects only the refresh
  action; old data stays visible with its age indication. Disable manual refresh
  when unreachable or already refreshing. Initial no-sample state is unavailable
  or loading, never a fake number.
- Add typed FR/EN battery strings in `ui/src/i18n/translations/en.ts` and
  `fr.ts`, including accessible refresh and stale-reading labels. Extend the
  existing `TranslationDictionary` shape. Use `useLocale`, Paper and existing
  theme tokens; no extra icon, formatting or localization package.
- Update the existing sleep notification in both locales to neutral sleep
  wording: radios close, while charge observation/white indication may continue.
  Do not claim that every sleep request enters deep sleep or turns all hardware
  off. Preserve the existing notification kind and acknowledgement flow.
- Superseded by user decision after the hardware trial: the detailed row
  (`battery-status.tsx`: level · volts · state + refresh button) is removed.
  `battery-badge.tsx`, right-aligned on the DeviceCard name row in Settings, is
  the only battery display: optional arrow, tenths battery glyph, percent
  (`72 %` / `72%`). C → green (`success` token) `arrow-up`; N → red (`error`)
  `arrow-down`; F and numeric U → no arrow. No numeric level (null U, X,
  legacy, invalid, no sample) renders nothing, so unsupported and unavailable
  are no longer visually distinct. Old readings stay visible at 50 % opacity
  with a `Dernière mesure` / `Last reading` label prefix, e.g.
  `Batterie 72 %, décharge probable` / `Battery 72%, likely discharging`. Voltage
  is no longer displayed. On-demand reads remain on connection and on return to
  the foreground; there is no manual refresh control. The bullets above that
  describe row text, voltage and the refresh action are historical.
- Update accepted state locally within 500 ms after receipt; the four-second
  compatibility timeout is not a UI render delay. Hardware sample timing and
  network latency are separate from this app-side budget.

### 4.4 Verification and implementation discipline

- Add colocated tests in `utils/__tests__/battery-status.test.ts`,
  `stores/__tests__/battery-store.test.ts`,
  `hooks/__tests__/use-battery-session.test.ts`, and
  `components/__tests__/battery-status.test.tsx`. Extend existing BLE, HTTP,
  status-effects and DeviceSession tests rather than duplicating harnesses.
- Parser tests cover all five codes and HTTP parity, range boundaries, null
  consistency, whitespace, extra fields, fractional/nonfinite values and unknown
  codes. Specifically accept numeric U and null U over both transports; reject
  mixed U, numeric X and null C/N/F. Assert invalid input never overwrites a
  previous accepted reading, while valid numeric U replaces C/N and remains
  current with its level/voltage intact.
- Store/session tests cover per-device separation, initial read after link
  readiness, event-based periodic updates, reconnect freshness, stale expiry,
  foreground refresh, unmount/timer cleanup, one in-flight request, legacy BLE
  silence and HTTP404, optional failure without connection/notification changes,
  and late-response ordering across both event updates and session changes.
- Component tests cover FR/EN estimated C/N labels, voltage formatting,
  estimated full, numeric U versus unavailable/null U and unsupported,
  C → numeric U → null U transitions, current versus last-known readings, offline refresh
  disabling and loading without clearing a last-known value. Reuse shared
  factories in `ui/src/__tests__/test-support.ts`; do not copy mock boilerplate
  past the duplication gate.
- No production edits before orchestrator authorization. During implementation,
  append an `ui issue:` line to this feature's `negotiation.log` and pause if the
  agreed contract cannot be implemented. No new dependencies.
- Run focused tests during each item, then `cd ui && yarn test --runInBand` and
  `cd ui && yarn run check` before handoff; report actual results. Run
  `./features.sh check` after review and after implementation. E2E code remains
  owned by the E2E agent.

### 4.5 Documentation checked

Context7 was consulted for the installed Paper `^5.15.3` and zustand `^5.0.14`
versions. Paper's closest indexed documentation is v5.15.5 (same v5 line);
zustand documentation was served at v5.0.14. Recheck any new component prop or
library API needed during implementation against these package versions.

## 5. Commit Plan

1. `feat(ui): receive battery snapshots` — validated shared shape/token parser,
   BLE command and allowlist, optional HTTP read, ephemeral per-device store and
   shared status-effects wiring, with focused domain/service/store tests.
2. `feat(ui): display battery estimates` — DeviceSession request lifecycle,
   freshness and late-response guards, active device battery row, accessible
   manual refresh, FR/EN copy and neutral sleep notification; include session
   and presentation tests in the same commit.
3. `fix(ui): preserve ambiguous battery readings` — after the revised shared
   contract is agreed, accept numeric U in the common validator, distinguish
   indeterminate direction from unavailable readings, and use probable-state
   FR/EN labels; include parser/store/presentation regressions for both U forms.

Each new production file is wired into an existing consumer in its own commit so
the unused-file gate passes. The orchestrator owns commits and integration.

## 6. E2E Test Plan

The E2E agent owns the following journeys and any simulation changes. Static
HTTP snapshots can come from Prism's `BatteryStatus` example. BLE replies,
transitions, SSE delivery and legacy silence need the existing stateful
`ui/tests/e2e/web/tests/helpers/provisioning-stub.ts` (or equivalent contract-based
device fixture); Prism alone cannot model streaming transitions.

### Initial battery reading

- Paths: `ui/tests/e2e/web/tests/01_system_ready/battery-status.spec.ts` and
  `ui/tests/e2e/android/flows/01_system_ready/battery-status.yaml`.
- Story: select a usable device and see its battery near its identity.
- Simulated state: HTTP `GET /battery` is the canonical 3920 mV / 72% charging
  example; BLE `GET_BATTERY` replies `BATTERY:3920,72,C`.
- Assertions: estimated percentage, localized 3.92/3,92 V and probable-charging label are
  visible; the Bluetooth and Wi-Fi forms show equivalent values. No additional
  connection, error or battery notification appears.

### Live updates and capture

- Paths: `ui/tests/e2e/web/tests/02_nominal_capture/battery-transitions.spec.ts`
  and `ui/tests/e2e/android/flows/02_nominal_capture/battery-transitions.yaml`.
- Story: keep using the camera while battery telemetry changes.
- Simulated state: valid charging → `BATTERY:4200,100,F` →
  `BATTERY:4000,80,N` → `BATTERY:4000,80,U` on both active transport event
  sources, with a normal capture reply. Deliver an unchanged periodic battery
  event as well. Numeric U must preserve 80% / 4.00 V and replace the old N
  label with indeterminate direction; the sample remains current.
- Assertions: labels progress through probable charging, estimated full and probably not charging;
  no claim of USB attachment or certified completion; capture remains usable;
  periodic snapshots refresh freshness without user action. A foreground return
  invokes only the selected transport's read (no manual refresh control since
  the badge-only decision); web journeys assert the badge labels.

### Compatibility, invalid input and stale readings

- Paths: `ui/tests/e2e/web/tests/03_robustness_and_limits/battery-compatibility.spec.ts`
  and `ui/tests/e2e/android/flows/03_robustness_and_limits/battery-compatibility.yaml`.
- Story: legacy, unsupported and disconnected devices remain usable and honest
  about readings.
- Simulated states: HTTP404 / ignored `GET_BATTERY`; numeric U, null U and X
  snapshots; valid sample followed by mixed-null U or malformed/out-of-range
  input; disconnect;
  choose another device; delayed HTTP sample after a newer SSE event.
- Assertions: no invented numeric values; valid numeric U keeps voltage/level
  while reporting indeterminate direction, null U has unavailable values,
  unsupported differs from unavailable;
  malformed data preserves the last accepted sample; disconnect displays old
  data; another device never inherits it; newer event wins over late HTTP;
  refresh is disabled offline; capture/connection controls remain usable after
  legacy capability failure and no automatic transport switch occurs.

Run the applicable web/Android suites through the repository E2E workflow and
record any unavailable fixture/platform as a limitation. The LED cadence, real
charging circuitry and voltage accuracy require firmware/physical tests; app
journeys do not prove them.

## 7. Examples

- `ui/examples/` — this checkout has no such directory or curated UI examples.
  There is no existing battery example to reuse; the implementation follows the
  concrete application patterns below. Creating a general example catalogue is
  outside this feature's product scope.
- `ui/src/components/DeviceCard.tsx` and `ui/src/components/InfoRow.tsx` — existing
  card identity layout and Paper text/theme presentation.
- `ui/src/hooks/useCameraSettings.ts` — current exclusive-link readiness checks
  and a bounded optional BLE reply wait; use its patterns without adding a
  second parser or a per-render subscription.
- `ui/src/components/DeviceSession.tsx`,
  `ui/src/hooks/use-device-events.ts` and
  `ui/src/hooks/useDeviceBleSession.ts` — always-mounted sessions and shared
  status-effects dispatch on both transports.
- `ui/src/services/ble.ts` — one native/web token allowlist; new battery tokens
  must be forwarded before they can reach any shared parser.
- `ui/src/stores/camera-store.ts` — per-device zustand selectors and immutable
  updates; battery telemetry uses the same style without persistence.
- `ui/src/services/__tests__/status-effects.test.ts` and
  `ui/src/__tests__/test-support.ts` — module-boundary mocks and shared test
  factories that keep the duplication gate meaningful.

## Suggestions

- E2E agent: update existing stateful fixture assertions for probable C/N labels
  and add numeric-U versus null-U journeys, using both BLE and Wi-Fi, after the
  shared contract revision is agreed.
- Firmware/physical validation: record voltage against a meter and the fitted
  board's charge signal during near-full unplugging; app tests cannot establish
  estimation accuracy or reliably infer USB presence.
