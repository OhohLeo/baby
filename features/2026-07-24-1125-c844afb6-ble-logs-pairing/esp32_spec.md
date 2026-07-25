---
id: 2026-07-24-1125-c844afb6-ble-logs-pairing
spec: esp32
status: agreed
objection_count: 0
---

# ESP32 Review — BLE logs pairing

## 1. Verdict
**Agreed.** Feasible on ESP32-S3. No memory (>512 KB), power (≤100 mA), or
GPIO objections: this feature reuses the existing BLE GATT server
(`esp32-s3/lib/BleConnectivity/`) and the existing logger
(`esp32-s3/lib/Logger/`), adding only two GATT characteristics, a small BLE
log ring buffer, and an MTU bump — well inside the 512 KB per-feature RAM
budget and inside the existing connectivity-mode radio session.

The four on-wire constants that blocked round 1 (Log Control opcodes,
negotiated MTU, Log Stream framing, idempotency semantics) were pinned
NORMATIVELY by the Tech Lead in `feature.md` §2 and
`contracts/ble/gatt-profile.yaml` comments during negotiation round 2; see
§3 for the resolved blocks. The pinned values are all within the ESP32-S3
Bluedroid envelope and require no device-side reconciliation with the §3.b
internal decisions — they match verbatim. §4 (Implementation Plan) and §5
(Commit Plan) are filled below.

## 2. Active Objections
> None. All four round-1 objections were resolved in negotiation round 2 by
> the Tech Lead pinning the values NORMATIVELY in `feature.md` §2 and in
> `contracts/ble/gatt-profile.yaml` comments. See §3 for the resolved blocks.
> No new device-side infeasibility was introduced by the pinning: the pinned
> MTU target (512) and minimum (256) are within the ESP32-S3 Bluedroid envelope
> (`BLEDevice::setMTU(512)` ≤ 512 max), the pinned opcodes/idempotency
> semantics are implementable with a single `std::atomic<bool>` flag, and the
> pinned one-line-per-notify framing with ≤509 B payloads fits the existing
> 400 B `Logger.cpp` line buffer (`Logger.cpp:81`). Frontmatter set:
> `status: agreed`, `objection_count: 0`.

## 3. Resolved Objections
> Round-1 blocks, recorded as resolved once the on-wire values were pinned in
> `feature.md` §2 (Data Schema + Behaviour) and in `contracts/ble/gatt-profile.yaml`
> (Log Control / Log Stream comments, Baby Control MTU note). The resolutions
> below match the §3.b internal decisions verbatim — the pinning determined the
> exact constants the device will use, so no internal reconciliation was needed.

- Field: `ble.log_control.opcode`
  Issue: (round 1) Start/Stop opcode bytes were not defined anywhere on-wire,
    risking device↔UI contract drift.
  Resolution: Pinned in `feature.md` §2 Data Schema and `gatt-profile.yaml` →
    `Log Control` comments: `START = 0x01`, `STOP = 0x00`, `0x02–0xFF` =
    unknown → device logs WARNING and ignores (no NACK; write-without-response-
    class). Matches the §3.b internal decision (opcode constants next to
    `BLE_CHAR_*` in `Config.h`).
  Status: resolved — Pinned in feature.md §2 + gatt-profile.yaml

- Field: `ble.mtu.negotiated_value`
  Issue: (round 1) Negotiated BLE MTU value was device-only and unobservable
    to a contract-mirroring UI.
  Resolution: Pinned in `feature.md` §2 Data Schema and `gatt-profile.yaml`
    service-level MTU note: device targets **512** (`BLEDevice::setMTU(512)`),
    minimum **256**; device REFUSES streaming (logs WARNING) if negotiated MTU
    `< 256`; max fragment = `min(negotiated_MTU, 512) - 3`. Matches the §3.b
    internal decision (`BleConnectivity.cpp:71` `setMTU(128)` → `512`).
  Status: resolved — Pinned in feature.md §2 + gatt-profile.yaml

- Field: `ble.log_stream.fragment_format`
  Issue: (round 1) Log Stream notify payload framing was undefined, risking
    device↔UI disagreement on delimiters, fragment size, and coalescing.
  Resolution: Pinned in `feature.md` §2 Data Schema and `gatt-profile.yaml`
    → `Log Stream` comments: exactly one complete JSON log line per
    notification, UTF-8, `\n`-terminated; no coalescing (one `notify()` per
    line); max payload `min(negotiated_MTU, 512) - 3`; over-cap lines truncated
    and still `\n`-terminated (lossy, never corrupt); app buffers ≤ 512 B.
    Matches the §3.b internal decision (BLE ring buffer sink reuses the
    `Logger.cpp:81` `json_line` payload verbatim; stream task truncates+`\n`-
    terminates against `min(MTU,512)-3`).
  Status: resolved — Pinned in feature.md §2 + gatt-profile.yaml

- Field: `ble.log_control.idempotency`
  Issue: (round 1) Start-while-streaming / Stop-while-idle semantics were
    spec-only but on-wire-observable.
  Resolution: Pinned in `feature.md` §2 Behaviour ("Idempotency /
    re-entrancy") and `gatt-profile.yaml` → `Log Control` comments:
    START while streaming = idempotent no-op (no cursor reset; log INFO
    "Start ignored: already streaming"); STOP while idle = idempotent no-op
    (log INFO "Stop ignored: not streaming"); unknown opcode = WARNING+ignore.
    Matches the §3.b internal decision (`std::atomic<bool> s_bleStreaming`
    toggled in `onWrite`; dual START writes collapse to the same flag set
    true — no cursor reset).
  Status: resolved — Pinned in feature.md §2 + gatt-profile.yaml

## 3.b Device-side feasibility review & internal decisions (no negotiation needed)
The following are internal to the device and require no contract pinning; they
are recorded here so the Implementation Plan can be written without re-deriving
them.

### BLE stack in use
The firmware uses the **Arduino-ESP32 Bluedroid BLE stack** (not NimBLE):
`#include <BLEDevice.h>` in `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp`
and the PlatformIO `espressif32`/`arduino` framework
(`platformio.ini:18-21`). Bluedroid supports an MTU up to **512** and a notify
payload of `MTU - 3` bytes per ATT packet. `BLEDevice::setMTU(...)` must be
called **before** `BLEDevice::createServer()` (already the case at
`BleConnectivity.cpp:71`); the value will be raised to 512.

### New GATT characteristics (UUIDs from `gatt-profile.yaml`)
On the `Baby Control` service
(`a1b2c3d4-1234-5678-9abc-def012345678`, already declared):
- **Log Control** `a1b2c3d4-1234-5678-9abc-def01234567b`
  — `PROPERTY_WRITE`, `format: uint8`. App→device opcode.
- **Log Stream** `a1b2c3d4-1234-5678-9abc-def01234567c`
  — `PROPERTY_NOTIFY`, `format: string`. Device→app UTF-8 log lines. A
  `BLE2902` CCCD must be added (mirrors the existing Status char at
  `BleConnectivity.cpp:88-90`).

`Config.h` gains two `constexpr char` UUID constants next to the existing
`BLE_CHAR_COMMAND`/`BLE_CHAR_STATUS` (lines 74-77) and two opcode constants.

### Log source & enqueue path
The log pipeline is `logger::log()` in `esp32-s3/lib/Logger/Logger.cpp:69`.
It already builds each Bunyan-style JSON line into a 400-byte stack buffer
(`json_line`, `Logger.cpp:81`) and concurrently pushes it to (a) `Serial` and
(b) the SD ring buffer. The BLE path is a **third sink** added to that same
`log()`: after the existing `#if LOG_ENABLE_SERIAL` / `#if LOG_ENABLE_FILE`
blocks, if BLE streaming is active, enqueue the same `json_line` string into a
new BLE log ring buffer (the content is identical to what Serial/SD receive —
no log format fork). This keeps a single source of truth for log formatting
and avoids running a separate log reader task.

### BLE log ring buffer & overflow policy
Separate from the existing 4096-byte SD ring buffer. Proposed BLE buffer:
`LOG_BLE_RING_BUFFER_SIZE = 4096` bytes (a `static std::array<char, 4096>`
protected by the same mutex pattern as the SD ring buffer). Overflow policy:
**drop oldest** (overwrite head over tail, advance tail) — log streaming is
best-effort and dropping the oldest lines is preferable to either blocking the
logger (which runs on the BLE/HTTP/loop task) or back-pressuring SD capture.
An atomic counter tracks dropped lines; a single WARNING is emitted to Serial
(not to the BLE stream, to avoid recursion) when the drop count crosses a
100-line boundary.

Streaming task: a dedicated FreeRTOS task (`log_ble_stream`, 4096 B stack,
pinned to core 0) drains the BLE ring buffer and calls
`pLogStreamChar->setValue(...); pLogStreamChar->notify();` per line. It must
NOT run from inside a BLE callback (same use-after-free discipline as
TRANSFER_COMPLETE at `main.cpp:104-109`). Per the pinned §2 framing, each
notify carries exactly one complete JSON log line (UTF-8, the same
`json_line` payload `logger::log()` produces at `Logger.cpp:81`), terminated
by a trailing `\n`. Before `setValue`, the task computes the fragment cap
`min(log_ble_get_negotiated_mtu(), 512) - 3` and, if the line (including its
`\n`) exceeds the cap, **truncates the line to the cap and writes the final
`\n` at offset cap-1** (lossy, never corrupt — per `feature.md` §2 Log
Stream / `gatt-profile.yaml` Log Stream comment). One `notify()` per line;
**no coalescing**. Reading the negotiated MTU uses
`pServer->getConnInfo(0)->getMTU()` (Bluedroid API); the value is cached on
`onConnect` so the stream task never blocks on a BLE callback path.

### Refuse-streaming-below-256 guard
Per the pin, the device REFUSES to start streaming if the negotiated MTU
is `< 256`. Concretely: the Log Control `START` opcode handler reads the
cached negotiated MTU; if it is `< 256`, the handler does NOT flip
`s_bleStreaming` to true, emits a pinned-ish WARNING (Serial-only, not the
BLE stream — to avoid recursing through `logger::log()` into the BLE ring
buffer before streaming is even allowed) of the form "Start refused: MTU
%d < 256", and returns. `STOP` is unaffected and remains a no-op when idle.
The 256 floor is independent of the 512 target: even if a central negotiates
less than the 512 requested, streaming can still proceed as long as the
negotiated value is ≥ 256 (fragment cap recomputed from the actual MTU).

### Backpressure / notification congestion
Bluedroid stacks notifications internally; if the central drains slowly the
BLE notify queue grows. Mitigation: the stream task checks
`pLogStreamChar->getSubscribedCount() > 0` (CCCD enabled) before notifying and
caps in-flight by sleeping ~5 ms between notifications if the buffer level is
above 75 % — gentle self-pacing. If the BLE buffer fills entirely, the
drop-oldest policy above bounds memory use.

### Disconnect semantics (device side)
Extend the existing `ServerCallbacks::onDisconnect` at
`BleConnectivity.cpp:47-51` to, in addition to restarting advertising:
1. set the streaming flag false (so `logger::log()` stops enqueuing to BLE),
2. drop (zero) the BLE log ring buffer's head/tail,
3. clear the "central subscribed" state for Log Stream.
The existing `linkReadyEmitted = false` reset is preserved. The app discards
its in-app log view independently (UI spec's concern).

### Re-entrancy internals (§2 pin applied)
Internally, the START/STOP handler is re-entrant-safe per the pinned
contract: a single `std::atomic<bool> s_bleStreaming` flag toggled by the
Log Control `onWrite`; the stream task reads it non-blockingly. Dual START
writes collapse to the same flag set true (no cursor reset, per
`feature.md` §2 Idempotency) and emit the pinned INFO line "Start ignored:
already streaming". STOP while idle emits INFO "Stop ignored: not
streaming". Unknown opcodes (0x02–0xFF) emit WARNING and ignore. The
stream task also watches CCCD enable/disable so it doesn't notify into an
unsubscribed peer.

### Rejected alternative: Wi-Fi-state characteristic
feature.md §1 explicitly says this feature does NOT introduce a Wi-Fi
characteristic (the Wi-Fi icon is present-only). agreed — no device work.

### Memory footprint (vs 512 KB budget)
- BLE log ring buffer: 4096 B (static).
- Per-line scratch the stream task memcpy's from ring → notify payload:
  512 B (static, reused).
- Stream task stack: 4096 B.
- Two new `BLECharacteristic` objects in Bluedroid heap: ~few hundred bytes each.
- `BLEDevice::setMTU(512)`: roughly proportional to MTU; well under 10 KB.
- Total ≈ < 16 KB. Far below the 512 KB per-feature budget.

### Power footprint
Streaming stays within the existing `ConnectivityMode` radio session (cold
boot / photo wake / long-press window), which already keeps BLE+Wi-Fi
active for the idle timeout. At idle with streaming off, behaviour is
unchanged. No new >100 mA continuous draw: BLE notify uses the controller's
existing connection intervals; the stream task is 5 ms-paced and sleeps in
between.

## 4. Implementation Plan
> Filled after negotiation round 2 pinned the on-wire values in
> `feature.md` §2 and `contracts/ble/gatt-profile.yaml`. The §3.b internal
> decisions are normative for the device side; this section orders the
> concrete, repo-grounded firmware steps `implement-feature` will take.

### Files / modules
- `esp32-s3/include/Config.h` (edit) — add three `constexpr char`
  UUID constants next to `BLE_CHAR_COMMAND`/`BLE_CHAR_STATUS` (lines 74-77):
  `BLE_CHAR_LOG_CONTROL = "a1b2c3d4-1234-5678-9abc-def01234567b"`,
  `BLE_CHAR_LOG_STREAM  = "a1b2c3d4-1234-5678-9abc-def01234567c"`, plus two
  `constexpr uint8_t` opcode constants `BLE_LOG_OPCODE_STOP  = 0x00` /
  `BLE_LOG_OPCODE_START = 0x01`, and the service-level guards
  `BLE_MTU_TARGET = 512`, `BLE_MTU_MIN_STREAMING = 256`,
  `BLE_LOG_APP_BUFFER_MAX = 512`, `LOG_BLE_RING_BUFFER_SIZE = 4096`.
- `esp32-s3/lib/BleConnectivity/BleConnectivity.h` (edit) — declare
  `startLogStreaming()`, `stopLogStreaming()`, `isLogStreaming()`,
  `logStreamingEnqueue(const char*, size_t)` (called by `logger::log()`),
  `logStreamingInit()`, `logStreamingTaskHandle()` and the disconnect-teardown
  hook `logStreamingOnDisconnect()`.
- `esp32-s3/lib/BleConnectivity/BleLogStreaming.{h,cpp}` (new) —
  encapsulates the BLE ring buffer (mirroring the `RingBuffer` record in
  `Logger.cpp:18-23`), `s_bleStreaming` atomic, the Log Control `onWrite`
  handler (`LogControlCallbackHandler`), the `log_ble_stream`
  FreeRTOS task, the MTU refusal guard, and the truncate+`\n` cap rule.
- `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp` (edit) — bump
  `BLEDevice::setMTU(128)` at line 71 to `BLEDevice::setMTU(cfg::BLE_MTU_TARGET)`;
  in `init()` after `pStatusChar` (lines 84-90) create the Log Control
  (`PROPERTY_WRITE`, callbacks `&logControlHandler`) and Log Stream
  (`PROPERTY_NOTIFY` + `BLE2902` CCCD with `&logStreamCccdCallbacks`)
  characteristics; cache the negotiated MTU in `ServerCallbacks::onConnect`;
  extend `ServerCallbacks::onDisconnect` (lines 47-51) to call
  `bleLogStreaming::onDisconnect()`.
- `esp32-s3/lib/Logger/Logger.cpp` (edit) — in `logger::log()` after the
  `#if LOG_ENABLE_FILE` block (lines 93-112), add a `#if LOG_ENABLE_BLE` (or
  unconditional, since BLE is always compiled) third sink that calls
  `bleConnectivity::logStreamingEnqueue(json_line.data(), len)` when
  `bleConnectivity::isLogStreaming()` is true. No format fork — the payload
  is the identical Bunyan JSON line Serial/SD receive.
- `esp32-s3/tests/unit/test_ble_connectivity/test_ble_connectivity.cpp`
  (edit) — add Unity host tests for opcode decode, idempotency, MTU refusal,
  and ring-buffer enqueue (mirrors the existing `isPingPayload` /
  `trySetLinkReadyForTest` patterns).

### GATT / HTTP surface
- Service `Baby Control` (`a1b2c3d4-1234-5678-9abc-def012345678`, already
  declared in `Config.h:74`).
- **Log Control** `a1b2c3d4-1234-5678-9abc-def01234567b` —
  `BLECharacteristic::PROPERTY_WRITE`, `format: uint8` (per
  `gatt-profile.yaml`). `onWrite` decodes exactly one byte from
  `pCharacteristic->getValue()`:
  - `0x01` (START): if `s_bleStreaming` already true → log INFO "Start
    ignored: already streaming" (no cursor reset); else read cached MTU,
    if `< 256` → log WARNING "Start refused: MTU %u < 256" and return;
    else set `s_bleStreaming = true`.
  - `0x00` (STOP): if `s_bleStreaming` false → log INFO "Stop ignored: not
    streaming"; else set `s_bleStreaming = false` (the stream task will
    drain remaining queued lines and then idle; no cursor is reset because
    there is no cursor — the ring buffer is drop-oldest).
  - `0x02–0xFF`: log WARNING "Unknown log opcode 0x%02X" and ignore (no
    status notify; WRITE-class cannot NACK).
- **Log Stream** `a1b2c3d4-1234-5678-9abc-def01234567c` —
  `BLECharacteristic::PROPERTY_NOTIFY`, `format: string`. A `BLE2902` CCCD
  is added (mirrors `pStatusChar` at `BleConnectivity.cpp:88-90`) with its
  own `BLEDescriptorCallbacks` flipping a `s_centralSubscribed` atomic on
  enable/disable; the stream task gates `notify()` on this flag.
- No HTTP changes on the device side — the `/health` removal is app-only
  (the firmware never served `/health`); the `httpServer` route table in
  `esp32-s3/src/main.cpp` is unchanged by this feature.

### Data & memory
- BLE log ring buffer: `static std::array<char, 4096>` in `BleLogStreaming.cpp`
  (reusing the `RingBuffer` struct pattern from `Logger.cpp:18-23`, with its
  own `SemaphoreHandle_t mutex` and `head`/`tail` indices). Overflow policy:
  drop-oldest (overwrite head over tail, advance tail) — best-effort; an
  atomic dropped-line counter emits a single Serial-only WARNING whenever
  it crosses a 100-line boundary (Serial-only to avoid recursion).
- Per-line scratch in the stream task: `static std::array<char, 512>`
  (`BLE_LOG_APP_BUFFER_MAX`) reused for the truncate+`\n` step.
- Stream task stack: 4096 B (`xTaskCreatePinnedToCore`, core 0, priority 1,
  same shape as the existing `log_flush` task in `Logger.cpp:221-229`).
- Two new `BLECharacteristic` objects in Bluedroid heap: ~few hundred bytes
  each.
- `BLEDevice::setMTU(512)`: proportional to MTU; well under 10 KB.
- **Total ≈ < 16 KB** — far below the 512 KB per-feature RAM budget.

### Pin configuration
None. This feature adds no GPIO assignments; it reuses the existing BLE
controller and Wi-Fi radio. The `Baby Control` GATT service is already
declared. No conflict with camera, I2C, SPI, or I2S pins.

### Execution flow
1. Boot: `BleConnectivity::init()` runs as today; `BLEDevice::setMTU(512)`
   precedes `createServer()` (already the ordering at line 71 — only the
   integer changes).
2. `init()` creates Log Control and Log Stream characteristics on
   `pBabyControl`, attaches `LogControlCallbackHandler` to Log Control and
   a `BLE2902`+`LogStreamCccdCallbacks` to Log Stream.
3. `init()` calls `bleLogStreaming::init()` which allocates the ring
   buffer mutex and spawns the `log_ble_stream` task (pinned to core 0).
4. Central connects → `ServerCallbacks::onConnect` caches
   `pServer->getConnInfo(0)->getMTU()` into `s_negotiatedMtu`.
5. App enables Log Stream CCCD → `s_centralSubscribed = true`.
6. App writes `0x01` to Log Control → `LogControlCallbackHandler::onWrite`
   decodes START, checks `s_negotiatedMtu >= 256`, flips `s_bleStreaming`
   to true (or logs INFO/WARNING per the idempotency table above).
7. From this point, every `logger::log(...)` call (on any task) also calls
   `bleConnectivity::logStreamingEnqueue(json_line, len)`, which under the
   ring buffer mutex enqueues the line (drop-oldest on overflow).
8. The `log_ble_stream` task, while `s_bleStreaming && s_centralSubscribed`,
   pops one line from the ring buffer, applies the truncate+`\n` cap
   (`min(s_negotiatedMtu, 512) - 3`), calls
   `pLogStreamChar->setValue(...)` then `pLogStreamChar->notify()`, sleeps
   ~5 ms if buffer level > 75 %.
9. App writes `0x00` → `s_bleStreaming = false`; the stream task drains
   the ring buffer already queued (no flush) and idles. Subsequent
   `logger::log()` calls skip the BLE enqueue fast path.
10. Central disconnects → `ServerCallbacks::onDisconnect` (extended) calls
    `bleLogStreaming::onDisconnect()`: sets `s_bleStreaming = false`,
    `s_centralSubscribed = false`, zeroes ring buffer head/tail, then
    proceeds with the existing `startAdvertising()` (line 50).

### Watchdog / power / teardown guardrails
- The `log_ble_stream` task must not run inside a BLE callback to avoid
  use-after-free of `BLECharacteristic*` handles during stack teardown — the
  same discipline as `shutdownRequested` / `TRANSFER_COMPLETE` deferred to
  `loop()` in `main.cpp:104-109` and `main.cpp:320-331`. The handler only
  flips atomics; the task does the I/O.
- The stream task `notify()` is gated on `s_centralSubscribed` so it never
  notifies into an unsubscribed peer (which would silently drop in Bluedroid
  anyway, but gating avoids needless `setValue` work and a cram-full
  internal queue).
- No `>100 mA` continuous draw: BLE notify uses the controller's existing
  connection intervals; the stream task is 5 ms-paced and sleeps in between.
  Streaming stays within the existing `ConnectivityMode` radio session
  (cold boot / photo wake / long-press window). At idle with streaming off,
  device behaviour is unchanged.

### Tests (Unity host, `esp32-s3/tests/unit/`)
Add to `test_ble_connectivity/test_ble_connectivity.cpp` (which already
follows the `isPingPayload` / `trySetLinkReadyForTest` host-test patterns):
- `test_log_control_decode_start_stop` — feeds `0x01`/`0x00` to the Log
  Control handler and asserts `isLogStreaming()` toggles.
- `test_log_control_idempotent_start_while_streaming` — second `0x01` while
  streaming keeps `isLogStreaming()` true and asserts an INFO-equivalent
  flag/path is hit (no cursor reset observable).
- `test_log_control_idempotent_stop_while_idle` — `0x00` while idle keeps
  `isLogStreaming()` false (INFO no-op).
- `test_log_control_unknown_opcode_ignored` — `0x42` leaves streaming
  state unchanged and asserts a WARNING was emitted.
- `test_log_control_refuse_below_mtu_256` — with `s_negotiatedMtu` set to
  200, `0x01` does NOT set `isLogStreaming()` (WARNING refusal path).
- `test_log_ring_buffer_enqueue_drop_oldest` — fills 4096 B + 1 and asserts
  the head wrapped over the tail and a dropped counter incremented.
- `test_log_stream_truncate_newline_cap` — enqueues an 800-byte line, sets
  `s_negotiatedMtu = 512`, drains one line from the stream-task drain
  helper, asserts the emitted payload is exactly 509 bytes (`512-3`) and
  the final byte is `'\n'`.

After implementation, run `./test.sh all` to validate (firmware build +
unit tests + lint fail-on-HIGH). Document results in
`features/2026-07-24-1125-c844afb6-ble-logs-pairing/negotiation.log` as
`tested:` lines.

## 5. Commit Plan
> Ordered, atomic Conventional Commit subjects (`implement-feature` will
> produce one commit per subject). Each subject ≤ 50 chars; the body is one
> sentence describing the contents. Run `./test.sh all` after the final
> commit and record results in `negotiation.log`.

1. `feat(ble): pin MTU 512 + log control/stream chars`
   — Raise `BleConnectivity::init()` `setMTU(128)`→`512`, add `BLE_CHAR_LOG_CONTROL`/`BLE_CHAR_LOG_STREAM` UUID constants to `Config.h`, and create the two characteristics on the `Baby Control` service with a `BLE2902` CCCD on Log Stream.
2. `feat(ble): decode log control opcodes idempotent`
   — Add `LogControlCallbackHandler::onWrite` decoding `START=0x01`/`STOP=0x00` with idempotent no-ops (INFO) and `0x02–0xFF` ignored (WARNING), toggling a single `std::atomic<bool> s_bleStreaming`.
3. `feat(ble): refuse streaming below MTU 256`
   — Cache negotiated MTU in `ServerCallbacks::onConnect` and make the START handler refuse streaming (WARNING) when `s_negotiatedMtu < 256`.
4. `feat(logger): add BLE log sink ring buffer`
   — Add a `LOG_BLE_RING_BUFFER_SIZE=4096` drop-oldest ring buffer as a third sink in `logger::log()` enqueuing the same `json_line` payload Serial/SD emit.
5. `feat(ble): add log_ble_stream task notify per line`
   — Spawn a pinned-to-core-0 4096 B FreeRTOS task that drains the BLE ring buffer and calls `setValue`+`notify` per line, applying the `min(MTU,512)-3` truncate+`\n` cap with no coalescing.
6. `feat(ble): teardown streaming on disconnect`
   — Extend `ServerCallbacks::onDisconnect` to stop streaming, drop the ring buffer, and clear the central-subscribed flag before the existing `startAdvertising()`.
7. `test(ble): unit test log control opcodes+mtu`
   — Add Unity host tests for opcode decode, idempotency, MTU<256 refusal, ring-buffer drop-oldest, and the truncate+`\n` fragment cap.

## 6. E2E Test Plan
> EMPTY — filled alongside §4 once objections clear. Planned coverage (draft):
> - `02_nominal_capture/` — Start/Stop over BLE reuses the Wokwi BLE scenario
>   harness (`tests/e2e/conftest.py`, `device_driver.py`); assert UTF-8 newline-
>   terminated JSON fragments appear on Log Stream after a START write and stop
>   after a STOP write.
> - `01_system_ready/` — on disconnect the device emits no further Log Stream
>   notifications and "Streaming stopped" appears on serial.
> - `03_robustness_and_limits/` — START-while-streaming and STOP-while-idle are
>   logged as idempotent no-ops on serial; unknown opcode is logged WARNING.

## Examples
> Per `AGENTS.md` §"Examples Section". Relevant existing code/tests to ground
> the implementation. All paths relative to `esp32-s3/`.

- **`lib/BleConnectivity/BleConnectivity.cpp`** — the live BLE GATT server:
  shows the exact pattern for creating characteristics on the `Baby Control`
  service, attaching write callbacks (`CommandCallbackHandler::onWrite`), adding
  a CCCD for notifications (`BLE2902` + `StatusCccdCallbacks`), and the
  `ServerCallbacks::onConnect`/`onDisconnect` hooks the new Log Control/Log
  Stream characteristics and the disconnect teardown decision (§3.b) extend.
  Entry: `init()` at line 69, `setMTU(128)` at line 71 (bumped to 512).

- **`lib/BleConnectivity/BleConnectivity.h`** — public surface the new
  `bleConnectivity::startLogStreaming()` / `stopLogStreaming()` helpers will
  join.

- **`lib/Logger/Logger.cpp`** — the log producer. `logger::log()` (line 69)
  builds the Bunyan JSON line into a 400 B buffer and fans it out to Serial +
  the SD ring buffer; the BLE log sink (§3.b) is a third fan-out branch added
  here. The SD ring buffer in the same file (`RingBuffer`, line 18; the mutex/
  head/tail pattern at lines 99-110) is the template for the new BLE log ring
  buffer.

- **`lib/BleConnectivity/BleCommandParser.{h,cpp}`** — example of parsing an
  app→device opcode/string payload; the Log Control `onWrite` will mirror this
  shape but decode a single `uint8_t` from `pCharacteristic->getValue()`.

- **`src/main.cpp`** — `handleBleCommand` (line 48) and the deferred-teardown
  discipline (`shutdownRequested` set in the BLE callback, consumed in `loop()`,
  lines 104-109 and 320-331) which the BLE stream-task/Stop handling must
  follow to avoid use-after-free inside BLE callbacks.

- **`tests/unit/test_ble_connectivity/test_ble_connectivity.cpp`** — the Unity
  host-test harness the new Log Control opcode-decode and Start/Stop state-
  flag tests (incl. idempotency) will be added to. Closely follows the
  `isPingPayload` / `trySetLinkReadyForTest` patterns.

- **`examples/Esp32-CamWebsocket`** — cross-stack reference showing ESP32-S3
  concurrent Wi-Fi + peripheral streaming (WebSockets) under tight RAM; useful
  for sizing the BLE streaming task and reflecting the existing power/RAM
  guardrails the new feature must not exceed.

- **`examples/arduino-esp32/libraries/Matter/src/Matter.cpp`** — reference for
  ESP32-S3 Bluedroid lifecycle (`CONFIG_BT_CONTROLLER_ENABLED`,
  `btMemReleased(BT_MODE_BLE)`, `kBLEDeinitialized` event) relevant to the
  MTU bump and the existing `BLEDevice::deinit(true)` teardown in `main.cpp`.