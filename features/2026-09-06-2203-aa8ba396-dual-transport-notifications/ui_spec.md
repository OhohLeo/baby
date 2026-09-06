---
id: 2026-09-06-2203-aa8ba396-dual-transport-notifications
title: Dual-transport notifications — the same events on Bluetooth and on Wi-Fi
spec: ui
status: agreed
objection_count: 0
created: 2026-09-06
---

# UI Review — Dual-transport notifications

## 1. Verdict

**Feasible, and it removes more app code than it adds.**

The app already has every piece except a producer for the Wi-Fi side: a
subscription handle shape (`StatusSubscription`, `ui/src/services/ble.ts:27-30`),
a refcounted fanout registry (`:1140-1148`), a token allowlist (`:265-322`), and
four pure token-to-`Partial<Device>` mappers. What it does not have is a **single
place** where an event enters the app: three consumers subscribe independently
and each re-parses the same raw string
(`ui/src/hooks/useDeviceBleSession.ts:225`, `ui/src/hooks/useCameraSettings.ts:75`,
and the Wi-Fi form via sibling helpers).

This feature builds the abstraction that `core-affinity-split`'s
`ui_spec.md` §4.5b-§4.5d specified in detail and never built — `StatusToken`,
one normaliser, one dispatcher — and gives it a second producer.

**The one thing that needs arguing is O1**, the objection on which SSE was
rejected in this repo. It is answered in §3 with a verified counter-fact, not a
preference. If that argument does not hold, this feature does not ship as
designed, so it is stated first and with its evidence.

## 2. Active Objections

**None.**

## 3. Resolved Objections

- Field: `Transport` — Server-Sent Events on React Native
  Issue: **This repo has already rejected SSE on app grounds.**
  `features/2026-08-02-1830-52f27a19-core-affinity-split/ui_spec.md:307-322`
  records objection O1 verbatim: "The prior §2.4 design required `EventSource` /
  streaming `Response.body` on React Native **native**, which RN ships neither
  of, and the dependency set forbids a new SSE/streaming-fetch client". It was
  resolved by replacing SSE with a polled `GET /logs`, and the ban was restated
  normatively in `contracts/http/openapi.yaml:626-640` ("no streaming and no new
  dependency") and re-confirmed for status in the same spec's R3.
  Reopening an objection the repo settled needs new information, not a new
  opinion. Here it is.
  Resolved by: **the premise is true but incomplete.** React Native ships
  neither `EventSource` nor a streaming `Response.body` — and it does ship a
  third path: **`XMLHttpRequest` with incremental delivery**, which is precisely
  what `react-native-sse` is built on. Verified against the React Native 0.86
  actually installed in this repo:
  - `node_modules/react-native/Libraries/Network/XMLHttpRequest.js:706-715` —
    `addEventListener` sets `_incrementalEvents = true` for `readystatechange`
    and `progress`, with the comment "If we dont' have a 'readystatechange' event
    handler, we don't have to send repeated LOADING events with incremental
    updates to responseText".
  - `:572-573` — `send()` enables incremental mode from
    `this._incrementalEvents || !!this.onreadystatechange || !!this.onprogress`.
  - `:379-398` — `__didReceiveIncrementalData` appends to `_response` and calls
    `setReadyState(this.LOADING)` per chunk.
  So a ~120-line SSE reader is implementable on the **existing** stack with
  **zero new dependencies**, which also satisfies the second half of O1 (the
  dependency lockdown at `ui/AGENTS.md:34-37`). On web, `EventSource` is native;
  the two live in a `.ts` / `.web.ts` platform pair (§4.1).
  Status: resolved (new evidence)

- Field: `Data Schema` — "strictly identical payloads on both transports"
  Issue: Taken literally this means migrating the BLE Status characteristic to
  JSON. That is a breaking wire change across `gatt-profile.yaml`, twelve
  firmware notify wrappers, seven app parsers, `ble.test.ts` (920 lines) and the
  web E2E stubs — for a property the app can have without any of it.
  Resolved by: **normalising in the client** (HITL decision, 2026-09-06). BLE
  keeps its tokens, SSE carries the token verbatim inside its JSON envelope, and
  `parseStatusToken` produces one shape for both (§4.2). The business code sees a
  single form, which is the actual requirement in feature.md §1 ("the transport
  underneath is an implementation detail it does not consult").
  Status: resolved

## 4. Implementation Plan

### 4.1 `services/sse.ts` / `services/sse.web.ts` — the transport

Platform variants via Metro suffix resolution (`ui/CONVENTIONS.md:18-20`), which
are also **exempt from the jscpd duplication gate** (`:48-52`) — the right tool
here, since the two arms are genuinely different mechanisms with the same shape.

Both export the same function, returning the existing handle type so callers
stay uniform with the BLE path:

```ts
export function openEventStream(
  baseUrl: string,
  opts: { logs?: boolean },
  handlers: { onStatus(json: string): void; onLog(json: string): void; onError(): void },
): StatusSubscription;   // { remove(): void; ready: Promise<void> }
```

**`sse.web.ts`** — `new EventSource(url)`, `addEventListener('status'|'log_stream')`,
`ready` resolved on `onopen`, `remove()` calls `close()`.

**`sse.ts` (native)** — `XMLHttpRequest`, `addEventListener('readystatechange')`
to enable incremental mode, parse the SSE framing (`event:` / `data:` lines,
records separated by a blank line) out of `responseText`.

**The trap that must be handled explicitly:** RN does `_response += responseText`
(`XMLHttpRequest.js:390-392`), so **the buffer grows without bound** for the
lifetime of the stream. On a log feed that is a memory leak measured in
minutes. The reader therefore:

1. keeps a consumed-offset and only scans the new slice each time;
2. **forces a reconnect once `responseText.length` passes a cap** (256 KB),
   which is cheap because the device sends a full snapshot on connect (§4.3) —
   nothing is lost by restarting the stream.

Reconnection is bounded and backed off, reusing `HTTP_RETRY_DELAYS_MS`
(`ui/src/services/http-retry.ts:17`) rather than inventing a second delay ladder.
`EventSource` reconnects on its own; the native arm must do it by hand, so the
backoff lives in `baby-control-client.ts` and both arms report failure through
`onError` — one policy, two mechanisms.

### 4.2 `utils/status-token.ts` — one normaliser

```ts
export type StatusToken = { token: string; arg?: string };
export function parseStatusToken(raw: string): StatusToken;
```

Split on the **first** `:` only, matching the firmware and the GATT profile. Fed
from both transports: the BLE arm passes the raw notify payload; the SSE arm
passes the `token` field of the JSON envelope. **One parser, one vocabulary** —
and it is the shape already specified as `StatusToken` in
`features/2026-08-02-1830-52f27a19-core-affinity-split/ui_spec.md` §4.5b.

This also satisfies the jscpd gate, which would otherwise fail on two
near-identical BLE/HTTP parsing arms (`.jscpd.json`, `minTokens: 50`).

The existing mappers are unchanged and keep their meaning: `parsePhotoToken`
(`ui/src/utils/photos.ts:20-33`), `applyBleV2StatusToken`
(`ui/src/utils/wifi-provisioning.ts:218-267`), `parseCameraSettingsToken`. They
move to consuming a `StatusToken` rather than re-splitting a string.

### 4.3 `services/baby-control-client.ts` — the common interface

```ts
client.on('status', (t: StatusToken) => void): () => void;
client.on('log_stream', (line: LogLine) => void): () => void;
```

- **Transport selection** reuses the predicate the app already has four copies
  of: `isWifiMode(connectionModeOf(device))`
  (`ui/src/utils/device-transport.ts`, used at `useCameraSettings.ts:64-67`,
  `PhotosScreen.tsx:77-86`, `connect-device.ts:52`, `DeviceBleSession.tsx:17`).
  Those four call sites collapse into this one.
- **Subscriber registry** modelled on the existing web fanout
  (`ble.ts:1140-1148`): a `Map<deviceId, Set<cb>>`, last-unsubscriber tears the
  transport down. That code already exists and already handles the hard part
  (invalidation on link death, `:1163-1172`); this generalises it rather than
  writing a second one.
- **BLE producer** is `subscribeStatusTokens` (`ble.ts:265-322`), which becomes
  internal to the client rather than a public entry point. **The allowlist stays
  exactly as it is** — it is the one place the vocabulary is enumerated, its
  comment at `:294-295` already says so, and both platforms share it.
- **SSE producer** is `openEventStream` (§4.1).
- **Deduplication.** feature.md §1 assigns repeat-detection to the app, and
  firmware `esp32_spec.md` §4.3 identifies exactly one event that legitimately
  arrives twice: `TRANSPORT:ble` during the `SWITCH:ble` window. Suppress a
  repeated `(token, arg)` pair within a short window (2 s) **while a switch is
  in progress**, not globally — `PONG` and repeated `NETWORKS:` are meaningful
  repeats elsewhere, and the device deliberately sends `NETWORKS:` three times
  (`gatt-profile.yaml`, "DELIVERY IS REPEATED"). Blanket dedup would break
  provisioning.
- **The connect snapshot needs no special handling.** It arrives as ordinary
  `status` events, so `applyBleV2StatusToken` already consumes it. That is the
  payoff of the firmware sending the snapshot as tokens rather than as a bespoke
  shape.

### 4.4 Consumers

- `hooks/useDeviceBleSession.ts` — the always-mounted session subscribes through
  the client instead of `subscribeStatusTokens` directly (`:225`). **It stops
  being BLE-only**, so it needs renaming (`useDeviceSession`) and its `null`
  gate at `DeviceBleSession.tsx:17` — which currently disables it entirely on
  Wi-Fi — must go. This is the single change that makes photo notifications work
  over Wi-Fi.
  Care required around `endSession`: `expectingBleTeardownRef` (`:83-100`)
  distinguishes an expected Wi-Fi hand-off from a link loss, and that logic must
  now also handle the mirror case (SSE closing because the device switched *to*
  BLE, which is expected and must not raise a "sleeping" notification).
  The heartbeat (`:205`, 30 s `PING`) stays **BLE-only** — over Wi-Fi the
  device's own `status` heartbeat is the liveness signal, and there is no HTTP
  `PING`.
- `hooks/useCameraSettings.ts` — the BLE arm (`:73-84`) goes through the client;
  the Wi-Fi arm keeps its `fetch` calls for the *request* but can now stop
  relying on silence-plus-timeout for the reply, since `CAM:` arrives as an
  event. **Keep `BLE_REPLY_TIMEOUT_MS` (`:31`) as the fallback** — a rejected
  `SET_CAM:` still emits nothing on both transports by contract, so silence
  remains the rejection signal and the timeout is still the only way to detect
  it.
- `hooks/use-log-streaming.ts` — gains the SSE source. The mutual-exclusion rule
  ("at most one log stream per device") is already specified
  (`core-affinity-split/ui_spec.md` §1.4) and already enforced app-side; it now
  spans two transports. The 50 ms render-batching flush (`:11`, `:134`) and the
  `PENDING_HIGH_WATER = 200` drop-oldest backpressure (`:15`, `:127-132`) are
  unchanged — they are about render cost, not transport.
  `LogLineReassembler` (`ble.ts:595-615`) is **not needed on the SSE path**: SSE
  delivers whole records, and the firmware strips the trailing `\n`
  (`esp32_spec.md` §4.4). Do not route SSE log lines through it.
- `services/transport-switch.ts` — the ad-hoc one-shot Status subscription built
  per switch (`:153-183`) is replaced by a `client.on('status')` filter. The
  functional-update discipline in `markStep` (`:41-48`) stays: it exists because
  the device's `SWITCH_FAILED:` can land *before* the write that triggered it
  resolves, and that race is transport-independent.

### 4.5 What does not change

- The BLE wire format, every existing BLE parser, and every existing BLE test.
- `services/http.ts` and `http-retry.ts` — request/response HTTP is untouched.
  SSE is additive.
- The Notification Center vocabulary (`types/notification.ts`). The two kinds
  produced from wire events (`'photo'`, `'sleeping'`) simply start being produced
  on Wi-Fi too, via the same code path. The deliberate exclusions stay:
  `PHOTO_FAILED` is `console.warn` only (`useDeviceBleSession.ts:239-241`), and a
  bring-up failure is deliberately not a feed entry (`:155-160`, "the red tile is
  the signal").
- Photo idempotency: the shared `PHOTO:<id>` handler de-dups on id, as
  `core-affinity-split/ui_spec.md` §4.5c already required.

### 4.6 Commit gates

- **`knip:files`** fails on a file nothing imports (`ui/CONVENTIONS.md:54-59`).
  `sse.ts`, `status-token.ts` and `baby-control-client.ts` must be **wired into
  their consumers in the same commit that creates them** — a scaffolding-first
  commit will not pass.
- **`jscpd`** (`minTokens: 50`) is why §4.2 exists as a shared parser and why the
  two SSE arms are platform variants rather than two files in one module.
- `yarn run check` = `format:check` + `lint` + `typecheck` + `dup` +
  `knip:files`.

## 5. Commit Plan

1. `feat(ui): add the status token normaliser` — `utils/status-token.ts` plus the
   mappers moved onto `StatusToken`, wired into the existing BLE consumers so
   nothing is orphaned.
2. `feat(ui): read server-sent events on both platforms` — `services/sse.ts`
   (XHR incremental, consumed-offset reader, reconnect-on-cap) and
   `services/sse.web.ts` (`EventSource`).
3. `feat(ui): add the transport-agnostic device client` —
   `services/baby-control-client.ts` with the subscriber registry, transport
   selection and switch-window deduplication.
4. `refactor(ui): route the device session through the client` — rename
   `useDeviceBleSession` to `useDeviceSession`, drop the Wi-Fi `null` gate, and
   handle the expected-SSE-close case.
5. `refactor(ui): read camera settings and switch progress through the client` —
   collapse the per-call transport derivation in `useCameraSettings` and the
   one-shot subscription in `transport-switch`.
6. `feat(ui): stream logs over Wi-Fi` — SSE source in `use-log-streaming`, with
   the one-stream-per-device rule spanning both transports.
7. `test(ui): cover the event client across transports` — unit tests below.
8. `test(e2e): assert notification parity on both transports` — Playwright specs
   below.

## 6. E2E Test Plan

**Unit (`src/**/__tests__/`).** Follow the established module-boundary mocking
pattern: `ble.test.ts` mocks `react-native-ble-plx` wholesale with a `__mocks`
bag; `useDeviceBleSession.test.ts` drives tokens through a captured callback via
`emitStatusToken`. Reuse both shapes.

- `services/__tests__/sse.test.ts` — a fake `XMLHttpRequest` delivering
  incremental `responseText`: multi-chunk records, a record split across two
  chunks, an unknown event name ignored, and **the reconnect-on-cap path**
  (assert the transport is torn down and reopened, and that no line is
  double-delivered across the restart).
- `services/__tests__/baby-control-client.test.ts` — transport selection from a
  `Device`; last-unsubscriber teardown; `TRANSPORT:ble` deduplicated during a
  switch but `NETWORKS:` **not** deduplicated (the repeat is the delivery
  mechanism); subscribers on both event names fed from one stream.
- `utils/__tests__/status-token.test.ts` — first-`:` split; a bare token yields
  no `arg`; a value containing `:` survives intact (a Wi-Fi password shape); a
  `CAM:` CSV is not further parsed.

**Web E2E (`ui/tests/e2e/web/tests/`).**

### `notifications-over-wifi.spec.ts` (new)
- **User Story**: with the device on Wi-Fi, a photo announces itself.
- **Steps**: extend the hand-written stub
  (`tests/helpers/provisioning-stub.ts`) with an `/events` source driven from
  the same `state.transport` closure that already backs both wire surfaces
  (`:52-57`); drive a photo event.
- **Assertions**: the Notification Center gains a photo entry and the photo
  screen updates — identical to the Bluetooth journey in `capture.spec.ts`.

### `log-feed.spec.ts` (amended)
- Add a Wi-Fi arm asserting the feed fills from `/events` and that switching
  transport does not produce two concurrent feeds.

### `connection-mode-transitions.spec.ts` (amended)
- Assert `SWITCHING:` / `TRANSPORT:` progress is now driven by the event stream
  on the Wi-Fi side, and that the duplicate `TRANSPORT:ble` at the switch
  boundary produces exactly one UI transition.

**Mocking note.** **Prism cannot serve this.** It replays static OpenAPI
examples with no state — the reason the hand-written stub exists is recorded at
`provisioning-stub.ts:52-57`. For the one spec that must exercise real streaming
semantics and real CORS, use `startDeviceHttpServer()` (`:545`), the actual
`node:http` socket already used for genuine preflight behaviour (`:526-543`); a
`route.fulfill` body is handed to the renderer as same-origin and would not
exercise either.

**Android E2E** — no new Maestro flow. The existing flows run against a release
APK with no testIDs, and asserting on a push event that arrives asynchronously is
not something that harness expresses well. Coverage for the native XHR reader is
the unit test plus `./tests.sh e2e android hotspot`, which already exercises the
real device over Wi-Fi.

## 7. Examples

- `ui/src/services/ble.ts:1140-1224` — the refcounted Status fanout for Web
  Bluetooth: the registry, the shared handler, and last-subscriber CCCD teardown.
  §4.3's subscriber registry generalises this rather than writing a second one.
- `ui/src/services/ble.ts:265-322` — the token allowlist, the single place the
  event vocabulary is enumerated, shared by both platforms.
- `ui/src/hooks/useDeviceBleSession.ts:83-178` — `expectingBleTeardownRef` and
  `endSession`, the three-way distinction between expected hand-off, sleep and
  bring-up failure that §4.4 must extend rather than replace.
- `ui/src/hooks/use-log-streaming.ts:11-15, 127-134` — the render-batching flush
  and drop-oldest backpressure, reused unchanged for the SSE source.
- `ui/src/services/transport-switch.ts:41-48` — why `markStep` is a functional
  update: the device's failure notify can beat the write that caused it.
- `ui/tests/e2e/web/tests/helpers/provisioning-stub.ts:52-57, 526-545` — the
  stateful hand-written stub and the real-socket server, and the recorded reason
  Prism is not used for these journeys.
- `node_modules/react-native/Libraries/Network/XMLHttpRequest.js:379-398,
  572-573, 706-715` — the incremental-delivery path that §3 rests on. Worth
  reading before writing `sse.ts`.
- `features/2026-08-02-1830-52f27a19-core-affinity-split/ui_spec.md:307-322,
  §4.5b-§4.5d` — the O1 objection this spec reopens, and the `StatusToken` /
  `handleStatusToken` design that §4.2 and §4.3 finally build.
