---
spec: esp32
status: agreed   # under_review | objection_raised | agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict

**Feasible, and small.** The firmware side of this feature is one new HTTP route plus a
corrective contract edit. Every mechanism it needs already exists and is already exercised
by the BLE path:

- The sleep sequence (`enterDeepSleepWithNotice()`, `src/main.cpp:1983-1988`) is written,
  tested and reachable today from the BLE `SLEEP` opcode.
- The deferred-shutdown request (`ShutdownRequest::SleepWithNotice`, `src/main.cpp:57-62`)
  is exactly the seam an HTTP handler needs, and it exists precisely so a *callback* never
  tears down the stack it is running inside.
- The injected-backend pattern for HTTP routes (`TransportSwitchHandler`,
  `CaptureHandler`, `lib/HttpServer/HttpServer.h:42-65`) gives a route in the library a
  way to reach `src/main.cpp` state without an `extern` — mandatory here, because
  PlatformIO does not compile `src/` into `pio test`.

The four connection modes introduce **no new device-side concept**. The device already
distinguishes `ble` / `wifi_ap` / `wifi_sta` and reports them; "direct" and "network" are
app-side names for two states it already enters via `START_AP` and `SWITCH:wifi`
respectively. Nothing in the firmware needs to know the modes exist.

**Two findings worth recording:**

1. `POST /sleep` is already fully specified in `/contracts/http/openapi.yaml:376-402` with
   the `SleepResult` schema at `:745-758`, but **no handler was ever registered**
   (`lib/HttpServer/HttpServer.cpp:417-427`). The contract has been describing an endpoint
   the device answers 404 to. This feature closes that gap; the contract itself needs no
   change for sleep.
2. The declared log-line shape in `/contracts/http/openapi.yaml:814-847` (`LogStreamEvent`)
   sets `additionalProperties: false` with `required: [level, tag, msg, time, v]`, but
   `lib/Logger/Logger.cpp:115-119` emits `name`, `hostname` and `pid` as well. A strict
   validator rejects genuine device output. This is a contract bug, not a firmware bug —
   the firmware format is the one both the BLE profile and the app agree on. Fix the
   schema, not the emitter.

## 2. Active Objections

None.

## 3. Resolved Objections

None raised.

## 4. Implementation Plan

### Files / modules
| File | Change |
| --- | --- |
| `esp32-s3/lib/HttpServer/HttpServer.h` | Declare `SleepHandler` + `setSleepHandler()`, following the `CaptureHandler` precedent at `:59-65`. |
| `esp32-s3/lib/HttpServer/HttpServer.cpp` | Add `handleSleep()`; register `pServer->on("/sleep", HTTP_POST, handleSleep)` in `start()`. |
| `esp32-s3/src/main.cpp` | Add `handleHttpSleepRequest()` backend; inject it beside the other three setters at `:1671-1677`. |
| `contracts/http/openapi.yaml` | Relax `LogStreamEvent.additionalProperties` / declare `name`, `hostname`, `pid`. No change to `/sleep`. |
| `contracts/mockoon-env.json` | Add a `POST /sleep` → 200 `{"status":"sleeping"}` stub so the mock stack answers it. |
| `esp32-s3/tests/unit/test_http_server/` | Unity coverage for the new outcome mapping. |

### HTTP surface
`POST /sleep` — already pinned by `/contracts/http/openapi.yaml:376-402`:
- **200** `{"status":"sleeping"}` (`SleepResult`, `:745-758`) — sleep sequence started.
- **500** `Error` — could not begin.

No request body. Following `handlePostCapture` (`HttpServer.cpp:368-395`), the route maps
an injected backend's outcome onto those codes and decides no policy itself:

```cpp
enum class SleepOutcome : uint8_t { Accepted, Failed };
using SleepHandler = SleepOutcome (*)();
```

`s_sleepHandler == nullptr` → 500, matching how the other routes degrade when their
backend is not injected (`:370-373`).

### Execution flow

```
loopTask: WebServer::handleClient()
  └─ handleSleep()
       ├─ noteActivity()                     // same first line as every other handler
       ├─ s_sleepHandler == nullptr ? 500 : ─┐
       │                                      │
       │   main.cpp::handleHttpSleepRequest() │
       │     └─ s_shutdownRequest = ShutdownRequest::SleepWithNotice
       │        return SleepOutcome::Accepted
       │                                      │
       ├─ pServer->send(200, …, {"status":"sleeping"})   ◄── RESPOND FIRST
       └─ return

loop() (same tick or the next)
  └─ switch (s_shutdownRequest) case SleepWithNotice:
       └─ enterDeepSleepWithNotice()          // magenta fade, GOING_TO_SLEEP, flush, sleep
```

**Why respond before requesting, not after:** `esp_deep_sleep_start()` never returns, and
`enterDeepSleepWithNotice()` tears the radios down. If the shutdown ran before
`pServer->send()`, the 200 would never reach the wire and the app could not distinguish
"accepted" from "device fell over". Setting the request flag is cheap and non-blocking, so
ordering it before the send costs nothing — but the *send* must complete first regardless.

**Why not sleep inside the handler:** the comment at `src/main.cpp:50-56` spells out the
rule for BLE callbacks — freeing the stack from inside its own callback is a
use-after-free. The same applies here: `handleSleep` runs inside `WebServer::handleClient`,
which still owns the client socket and the response buffer. Funnelling through `loop()`
also preserves the structural exactly-once guarantee that comment relies on.

### The SoftAP suppression — no bypass needed
`feature.md` §5 asked whether an explicit sleep request must bypass the device's
"stay awake while a hotspot is up" rule. **It already does, for free.** The
`s_shutdownRequest` switch at `src/main.cpp:2018-2029` runs *before* the `apBusy` /
`mscBusy` idle gate at `:2046-2059`. That gate only guards the *inactivity-timeout* path.
An explicit request short-circuits it and `return`s out of `loop()`.

This is the correct behaviour and worth stating: the request arrives over the very AP that
would otherwise suppress sleep, so honouring the suppression would make the endpoint
unreachable in exactly the situation it exists for.

One real interaction remains: `usbMsc::isMscActive()`. Cutting power while a USB host has
the volume mounted with a dirty FAT cache is the corruption path the gate at `:2052-2054`
exists to prevent, and that concern does not evaporate because the request was explicit.
**Decision: `handleHttpSleepRequest()` returns `Failed` (→ 500) when `usbMsc::isMscActive()`.**
The BLE `SLEEP` path does not currently make this check; leaving that asymmetry alone is
deliberate — widening it is out of scope and `USB_MSC=1` is not a default build.

### Data & memory
Negligible. One function pointer (4 B), one enum, one small `JsonDocument` in the handler
— the same stack shape as `handlePostCapture`. Nothing added to RTC memory, nothing to the
BLE or Wi-Fi buffers. Far inside the 512 KB budget.

### Pin configuration
Unchanged. The EXT1 wake source (GPIO 0) and the pre-sleep flush window
(`cfg::SLEEP_NOTIFY_FLUSH_MS`, 200 ms) are inherited from
`ble-heartbeat-deep-sleep-status` and untouched.

### `GOING_TO_SLEEP` on the Wi-Fi path — verified safe, no change needed
`enterDeepSleepWithNotice()` calls `bleConnectivity::notifyStatus(BLE_PAYLOAD_GOING_TO_SLEEP)`
(`src/main.cpp:1986`). Under the exclusivity invariant BLE is fully torn down whenever a
Wi-Fi transport is active, so on this path there is no subscriber.

**Checked during implementation: it is already a safe no-op.**
`lib/BleConnectivity/BleConnectivity.cpp` guards on both a `NotifyGate` and
`pStatusChar == nullptr` before touching the characteristic. The sleep sequence therefore
stays single-shaped for both entry points, with no branch on which one asked.

### `contracts/mockoon-env.json` — deliberately NOT extended
The stub was planned, then dropped on inspection: that file only carries `GET /health`,
`GET /status`, `GET /revisions` and `POST /upload`. Neither `/transport` nor `/capture` has
an entry, and both work — the web E2E stack drives its HTTP surface from the Prism mock of
`openapi.yaml` plus the hand-written page stub in
`ui/tests/e2e/web/tests/helpers/provisioning-stub.ts`. Adding `/sleep` there alone would
imply a role the file does not have.

### Tests
`esp32-s3/tests/unit/test_http_server/`:
- `handleSleep` with no injected backend → 500.
- Backend returning `Accepted` → 200 with body exactly `{"status":"sleeping"}`.
- Backend returning `Failed` → 500.
- The route is registered (present in the `start()` table).

Run `./test.sh all` (build + `pio check`, the CI gate) after implementation.

## 5. Commit Plan

1. `feat(http): add POST /sleep route` — `SleepHandler` seam in `HttpServer.h`,
   `handleSleep` + registration in `HttpServer.cpp`.
2. `feat(sys): wire http sleep to deferred shutdown` — `handleHttpSleepRequest` in
   `main.cpp`, injected beside the existing setters; MSC-active guard.
3. `fix(contracts): allow bunyan fields on LogStreamEvent` — declare `name`/`hostname`/`pid`
   so the schema matches what `Logger.cpp` actually emits, and drop them from `required`
   so the Logger's short internal variant validates too.
4. `test(http): cover sleep route outcome mapping` — Unity tests for the three cases.

After all commits run `./test.sh all` and record the result in `negotiation.log`.

## 6. E2E Test Plan

### 02_nominal_capture/test_http_sleep_request.py
- **User Story**: A user connected over Wi-Fi puts the device to sleep without returning
  to Bluetooth first.
- **Steps**: bring the device up on Wi-Fi (existing `START_AP` / `SWITCH:wifi` helpers) →
  `POST http://<ip>/sleep` → read the response before the link drops.
- **Assertions**: response is 200 with `{"status":"sleeping"}`; serial log contains
  "Sleep requested" then "Entering deep sleep"; the HTTP surface is unreachable afterwards.

### 03_robustness_and_limits/test_http_sleep_responds_before_teardown.py
- **User Story**: The acknowledgement always reaches the app, never lost to the teardown.
- **Steps**: `POST /sleep` and assert on the *response* rather than on serial ordering.
- **Assertions**: the client receives a complete 200 body; the serial log shows the
  deep-sleep entry strictly after the response was written.

### 03_robustness_and_limits/test_http_sleep_refused_during_msc.py
- **User Story**: A mounted USB volume is not yanked out from under the host.
- **Steps**: `USB_MSC=1` build with the volume mounted → `POST /sleep`.
- **Assertions**: 500; device stays awake; no "Entering deep sleep" in the serial log.
- **Note**: device-gated like the other USB-MSC e2e — skipped where the hardware is absent.

Run `./test.sh e2e` to validate.

## 7. Examples

| Example | Path | Why it is the reference |
| --- | --- | --- |
| Injected-backend HTTP route | `esp32-s3/lib/HttpServer/HttpServer.cpp:368-395` (`handlePostCapture`) | The exact shape `handleSleep` copies: `noteActivity()`, null-backend → 503/500, outcome → status code, no policy in the route. |
| Backend seam declaration | `esp32-s3/lib/HttpServer/HttpServer.h:53-65` | How `SleepOutcome` / `SleepHandler` / `setSleepHandler` should be declared and documented, incl. the `pio test` link-time rationale. |
| Deferred shutdown from a callback | `esp32-s3/src/main.cpp:50-62`, `:1051-1058`, `:2018-2029` | The BLE `SLEEP` opcode doing precisely what the HTTP route must do — set the flag, let `loop()` act. |
| The sleep sequence itself | `esp32-s3/src/main.cpp:1983-1988` (`enterDeepSleepWithNotice`) | Reused unchanged by both entry points. |
| Handler injection site | `esp32-s3/src/main.cpp:1671-1677` | Where `setSleepHandler(handleHttpSleepRequest)` goes. |
| Prior sleep contract | `features/2026-07-26-0150-f27e6861-ble-heartbeat-deep-sleep-status/` | Defines `SLEEP` / `GOING_TO_SLEEP` and explicitly defers the user-facing control to this feature. |
| Unity HTTP tests | `esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp:243-296` | The assertion style for opcode/outcome mapping tests. |
