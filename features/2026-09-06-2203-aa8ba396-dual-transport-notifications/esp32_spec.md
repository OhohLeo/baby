---
id: 2026-09-06-2203-aa8ba396-dual-transport-notifications
title: Dual-transport notifications — the same events on Bluetooth and on Wi-Fi
spec: esp32
status: agreed
objection_count: 0
created: 2026-09-06
---

# ESP32 Review — Dual-transport notifications

## 1. Verdict

**Feasible.** The device already produces every event this feature asks for; it
simply has nowhere to send them once the BLE stack is gone. The work is a fan-out
seam plus a push channel on the Wi-Fi side.

The push channel is Server-Sent Events on a new `/events` route, which requires
replacing the synchronous Arduino `WebServer` with `ESPAsyncWebServer`. That is
the expensive part of this feature and it is a deliberate, HITL-approved choice
(see §3): a maintained SSE stream on the current server would occupy the one
connection it can serve, and photos, capture and camera settings would stop
answering for the stream's lifetime.

**RAM is not the risk here. Task affinity and ordering are.** The net memory
change is roughly flat to −10 KB (§4.9), comfortably inside the ≤512 KB
per-feature budget. What can actually break the device is subtler: a second
FreeRTOS task on a second core reaching into state that was written by exactly
one task, a watchdog that stays armed through the deep-sleep teardown, and the
`SWITCH:ble` coexistence window being preempted by a high-priority network task.
§4.10 is the register for those, and three of them are mitigated by build flags
that look inert and are not.

Two hazards documented in the current code are **designed out** rather than
worked around by this migration, which is worth stating because it changes the
cost/benefit of the rewrite:

- `HttpServer.cpp:393-396` — a slow client starving the loop-task watchdog past
  its budget and aborting the whole device mid-transfer (hardware-observed). The
  loop task is no longer on the transfer path at all.
- `HttpServer.cpp:90-97` — `_uploadReadByte` spinning on a half-open socket and
  never terminating, which is the reason the SD mutex cannot be held across an
  upload. Async is event-driven; there is no blocking socket read left.

## 2. Active Objections

**None.** Two things I would normally reject were pre-empted by the feature
brief and are recorded in §3 as resolved rather than raised.

## 3. Resolved Objections

- Field: `Behavior` — "the same events on both connections"
  Issue: Read as *simultaneous* emission this is not implementable. The
  exclusivity invariant (`src/Transport.cpp:333-361`) deinitialises the BLE
  stack on every Wi-Fi bring-up, and its justification is a hardware
  measurement, not a preference: with a BLE central connected the shared 2.4 GHz
  radio is time-sliced by RF coexistence and TCP mostly blackholes — 0-1 HTTP
  requests served in ~40 s.
  Resolved by: **feature.md §1 "The two connections are never up at the same
  time"**, which states the requirement as *whichever link is up carries the
  full set*. The fan-out sinks self-gate (§4.2); nothing consults transport
  state. The one sanctioned overlap is the existing `SWITCH:ble` window, and
  feature.md already assigns repeat-detection to the app.
  Status: resolved

- Field: `Data Schema` — `battery_pct` in the originally proposed payload
  Issue: There is no battery measurement on this board. No ADC pin is assigned
  in `include/Config.h` (the pin enums cover SD_MMC, BUTTON and RGB only), and
  `lib/USBMscManager/USBMscManager.h:50` records that the DevKit does not even
  route VBUS to a GPIO, so there is no power-source detection either. A
  hard-coded or null field would be a contract surface that can never become
  true without a hardware decision.
  Resolved by: **feature.md §2 Hardware** — "battery level is not part of this
  feature". Only `storage_free` and device uptime are reported, both of which
  the device already computes.
  Status: resolved

**The objection this feature would normally have attracted, and why it does not
stand.** A held-open socket per listener was one of the two grounds on which SSE
was rejected in `features/2026-08-02-1830-52f27a19-core-affinity-split/esp32_spec.md:38-42`
("a poll holds its socket only for the request duration, then closes — freeing
~3 KB of LWIP PCB that the SSE design kept live for the stream's lifetime"). That
figure is right and it still applies. What changed is that it is now measured
against a **−16 384 B** saving from deleting `s_txChunk` (§4.9), so two
listeners cost less than the buffer the migration removes. The other ground of
that rejection was app-side and is answered in `ui_spec.md`. The unaddressed
part of the old objection — "a wedged-consumer close policy nobody wrote" — is
written here, in §4.7.

## 4. Implementation Plan

### 4.1 Dependencies and build flags

`platformio.ini`, `[base] lib_deps` gains the **maintained ESP32Async forks**.
The me-no-dev originals are unmaintained against Arduino-ESP32 core 3.x, and
both names exist in the registry under both owners — **the owner prefix is
mandatory**, or PlatformIO can resolve the dead ones and the failure is a link
error, not a resolution error.

```ini
    ESP32Async/AsyncTCP@^3.4.0
    ESP32Async/ESPAsyncWebServer@^3.7.0
```

Resolve once with `pio pkg install -d esp32-s3 -e realhw`, record the exact
versions from `.pio/libdeps/realhw/*/library.json`, and freeze them to `@=` in a
follow-up commit. `^` is house-consistent for the first landing (the other two
deps use it), but the freeze matters more than usual here: the chunked-response
and request-continuation APIs this design depends on both moved across 3.x
minors.

Do **not** set `lib_compat_mode = strict` or `lib_ldf_mode = chain`, even though
the upstream docs suggest them. `lib/Logger/Logger.cpp:11-16` records that
`logger::setBleLogSink` exists *because* the dependency finder does not
propagate NimBLE headers into the Logger compile path — that behaviour is
load-bearing. `chain` is already the default so setting it is a no-op; `strict`
is the one that can change resolution.

Build flags, appended to `[base] build_flags`:

```ini
    ; AsyncTCP task on Core 1. Core 0 already carries the Wi-Fi driver, the BLE
    ; controller and host, loopTask, log_flush and log_stream. See R4.
    -DCONFIG_ASYNC_TCP_RUNNING_CORE=1
    ; 8192, not the upstream wiki's 4096: every HTTP handler now runs on THIS
    ; task and logger::log parks ~956 B of stack arrays per call
    ; (lib/Logger/Logger.cpp:106-119). Same reasoning that took
    ; CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE from 4096 to 8192.
    -DCONFIG_ASYNC_TCP_STACK_SIZE=8192
    -DCONFIG_ASYNC_TCP_PRIORITY=10
    -DCONFIG_ASYNC_TCP_QUEUE_SIZE=64
    -DCONFIG_ASYNC_TCP_MAX_ACK_TIME=5000
    ; MANDATORY — see R1. Not a tuning knob.
    -DCONFIG_ASYNC_TCP_USE_WDT=0
    -DSSE_MAX_QUEUED_MESSAGES=8
```

**Core affinity, argued.** Core 0 hosts loopTask and the Arduino event task
(`-DARDUINO_RUNNING_CORE=0`), the Wi-Fi driver, the NimBLE host (8192 B),
`log_flush` (4096 B, `Logger.cpp:303`) and `log_ble_stream` (4096 B,
`BleLogStreaming.cpp:295`). Core 1 hosts exactly one task, `photo_capture`
(12288 B, prio 2), which spends nearly all its life blocked on
`ulTaskNotifyTake(pdTRUE, portMAX_DELAY)` (`src/CaptureService.cpp:214`). Core 1
is the obvious placement and it is the mitigation for R4.

**Priority, argued.** Keep the default 10. On Core 1 it only ever preempts
`photo_capture` (prio 2), and that ordering is the one we want: a capture blocks
on the SD lock and yields anyway, whereas starving `async_tcp` past
`CONFIG_ASYNC_TCP_MAX_ACK_TIME` drops connections. Lowering it buys nothing once
off Core 0.

**Gating checks before any route is written.** Confirm in
`.pio/libdeps/realhw/ESPAsyncWebServer/src/`:

1. `RESPONSE_TRY_AGAIN` exists — required by the `/photos` chunk callback (§4.6).
2. `AsyncWebServerRequest::pause()` returning `AsyncWebServerRequestPtr` exists —
   required by `POST /capture` and the preview ladder (§4.5, §4.6).
3. The path-template form `server.on("/photos/{id}", …)` with
   `request->pathArg(0)`. If absent, fall back to `"/photos*"` with suffix
   parsing.
4. The macro name for the SSE queue cap.

If (2) is missing the design has no clean answer for `POST /capture`: the
fallback is `202 Accepted` with the id arriving later on the event stream, and
that is a **contract amendment** (`openapi.yaml` pins `200 {"id":n}`), not a
firmware decision. Raise it rather than taking it.

### 4.2 `lib/EventBus/` — one fan-out, two transports

New library. It links **neither** NimBLE **nor** ESPAsyncWebServer; sinks are
injected function pointers. This is the dependency inversion the repo already
uses three times (`logger::setBleLogSink` at `Logger.cpp:359`,
`httpServer::setTransportKindProvider` at `HttpServer.h:35`,
`usbMsc::setCameraGateCallbacks` at `src/main.cpp:121`), and the reason is
recorded at `HttpServer.h:31-34`: `src/` is not compiled into `pio test`, so an
`extern` from a `lib/` module breaks every unit-test env that links it.

```cpp
namespace eventBus {

// The canonical internal form is the BLE TOKEN. The BLE wire format does not
// change; the SSE payload is a projection of the token.
void publish(const String& token);

// Typed wrappers, name-for-name with bleConnectivity's, so migrating the call
// sites is a mechanical namespace swap.
void publishConnected(const String& mode);
void publishWifiFailed();
void publishWifiReady(const String& ip);
void publishNetworks(const String& csv);
void publishTransport(const String& kind);
void publishCameraSettings(const String& csv);
void publishSwitching(const String& kind);
void publishSwitchFailed(const String& kind);
void publishPhoto(uint32_t id);
void publishPhotoFailed();
void publishLinkReady();
void publishGoingToSleep();

// SEPARATE on purpose — see "the single-gate property" below.
void publishPhotoResult(bool ok, uint32_t id);

using TokenSink       = void (*)(const String& token);
using PhotoResultSink = void (*)(bool ok, uint32_t id);
using JsonSink        = void (*)(const char* json, size_t len);

void setBleSink(TokenSink sink, PhotoResultSink photoSink);
void setSseSink(JsonSink sink);

// Snapshot for a newly attached SSE listener — the analogue of
// bleConnectivity::emitLinkReady() (BleConnectivity.cpp:637).
size_t renderSnapshot(char* out, size_t outSize);

}  // namespace eventBus
```

`commands::wireHttpHandlers()` (`src/CommandSurface.cpp:391-398`) registers the
SSE sink; `commands::startBleStack()` (`:319-324`) registers the BLE pair.

**Routing: the sinks self-gate; EventBus never consults transport state.**
`publish()` calls every registered sink unconditionally and each sink is
responsible for being a no-op when its transport is down. The BLE sink already
is — after `teardown()` the characteristic pointer is null
(`BleConnectivity.cpp:441`) and `notifyStatus` bails behind `NotifyGate`
(`:512-520`). The SSE sink checks `httpServer::isRunning()` and a non-zero
client count.

This is strictly better than asking `transport::activeTransportKind()`: no TOCTOU
against the teardown, no new cross-module dependency, and correct by
construction inside the switch window.

**Token → JSON encoding**, split on the **first** `:`:

```json
{"event":"TRANSPORT","value":"wifi_sta","token":"TRANSPORT:wifi_sta","timestamp":812345}
```

- `event` — the head. Bare tokens (`WIFI_FAILED`, `PHOTO_FAILED`, `LINK_READY`,
  `PONG`, `GOING_TO_SLEEP`) carry `"value":null`.
- `value` — the tail **verbatim**, never further parsed. `NETWORKS:` keeps its
  CSV, `CAM:` keeps its CSV, `PHOTO:42` yields the string `"42"`. The BLE side is
  a string too, so parity is preserved by *not* being clever here.
- `token` — the original, verbatim. **This is the parity guarantee**: the app's
  normaliser is literally the same function it already runs on BLE payloads, and
  a token added to the firmware later needs no app change to stay
  forward-compatible.
- `timestamp` — `millis()`, device uptime, the same clock `LogStreamEvent` uses.

Encoding mechanics: **no `JsonDocument`.** The tail can carry hostile bytes
(SSIDs inside `NETWORKS:`) so it needs escaping, but `JsonDocument`
heap-allocates on a path called from the NimBLE host task and from the Core-1
photo task. Use a bounded `escapeJsonInto()` (a trimmed copy of the escaper at
`Logger.cpp:71-100`) writing into a single `static std::array<char, 1024>` in
`.bss`, guarded by a FreeRTOS mutex taken with a **10 ms bounded timeout that
drops the event on contention** — the same best-effort/lossy policy as
`logStreamingEnqueue` (`BleLogStreaming.cpp:373-375`). 1024 B covers the worst
case: `NETWORKS:` is already clamped to `bleConnectivity::maxNotifyPayload()`
(≈509 B) at `src/Transport.cpp:254`, and escaping can at most double it.
**Release the mutex before calling either sink** — never hold it across an lwIP
write.

**Preserving `notifyPhotoResult`'s single-gate property.**
`bleConnectivity::notifyPhotoResult` (`BleConnectivity.cpp:558-573`) performs the
subscribed check *and* the notify under **one** `NotifyGate` acquisition. The
reason is at `:559-563` and again at `CaptureService.cpp:153-161`: Core 1 calls
it while Core 0 can be inside `teardown()`, and a decomposed
`isStatusSubscribed()` + `notifyPhoto()` pair is a cross-core use-after-free on
the GATT server.

So `publishPhotoResult` is **not** `publish(token)`. It gets a dedicated sink,
and that sink is `bleConnectivity::notifyPhotoResult` called **verbatim and
unmodified**. EventBus adds only the SSE half, encoded on the Core-1 stack —
`PHOTO:<id>` and `PHOTO_FAILED` are digits-only, so no escaping, no shared
buffer, no mutex:

```cpp
void publishPhotoResult(bool ok, uint32_t id) {
    if (s_blePhotoSink != nullptr) { s_blePhotoSink(ok, id); }  // ONE gate, untouched
    if (s_sseSink != nullptr) {
        char buf[128];
        s_sseSink(buf, renderPhotoResult(buf, sizeof(buf), ok, id));
    }
}
```

The gating asymmetry is deliberate: the BLE side emits only when a central is
*subscribed* (`s_statusSubscribed`, `:565`), the SSE side whenever a listener is
attached. The SSE analogue of "subscribed" *is* "attached".

**One carve-out that must not be migrated.** `LOG_REFUSED_MTU:<mtu>`
(`BleLogStreaming.cpp:333`) stays on `bleConnectivity::notifyStatus`.
`contracts/http/openapi.yaml:639-640` states it verbatim: "No MTU and no
`LOG_REFUSED_MTU:<mtu>` over HTTP". Routing it through EventBus would put a
BLE-only, contract-excluded token on the event stream.

### 4.3 The `onConnect` snapshot — the most important element of the SSE design

`finalizeWifiBringUp` (`src/Transport.cpp:305-391`) emits `CONNECTED:<mode>`,
`WIFI_READY:<ip>` and `TRANSPORT:wifi_*` at lines 310-320, and starts the HTTP
server **last**, at line 390. No SSE listener can exist at that point, so those
three events are structurally BLE-only and always will be.

**Do not reorder `finalizeWifiBringUp` to fix this.** That ordering is pinned to
the BLE notify flush window (`:355-359`) and to keeping TCP out of the
coex-degraded handoff (`:384-388`), and the E2E witnesses assert it.

The answer is on the other side: `AsyncEventSource::onConnect` sends a snapshot
`status` event carrying `TRANSPORT:<active>`, the IP, and `storage_free`. This
is the SSE analogue of `emitLinkReady()` and it is easy to forget precisely
because the BLE side gets the same guarantee for free from the CCCD subscribe
callback at `BleConnectivity.cpp:262-270`.

**Where `storage_free` belongs.** Not on every event.
`SD_MMC.totalBytes() - usedBytes()` walks the FAT allocation table under
`storage::SdLock`, and `GET /status` already declines to block for it
(`HttpServer.cpp:78-83` returns 0 rather than wait). Attaching it to
`publishPhotoResult` would make the Core-1 photo task re-take the card lock it
just released, on the hot path the whole preview feature exists to keep fast. It
is emitted in exactly two places: the `onConnect` snapshot, and a low-rate
`status` heartbeat riding the same tick as the SSE keep-alive (§4.7).

Separately, add `storage::sdFreeBytesCached()` — an atomic refreshed from
`loop()` at most every ~30 s — and switch `GET /status` to read it. Free space
changes on the order of photos, not milliseconds. This takes the SD lock off the
HTTP path entirely, which matters much more once handlers run on `async_tcp`.

**The `SWITCH:ble` window, exactly.** Reading `src/Transport.cpp:490-561`:

- Between `SWITCHING:ble` and LINK_READY, Wi-Fi is up and serving (`:496-497`)
  and BLE is advertising with no subscriber. The BLE sink runs but `notify()`
  with no subscriber is a stack-level no-op, so SSE is the only real consumer —
  which is right, since the SSE listener is the one that asked for the switch
  via `POST /bluetooth`.
- At `:517`, `setActiveTransport(BleActive)` emits `TRANSPORT:ble` **one line
  before** `httpServer::stop()` at `:518`. That single event goes out on **both**
  transports. This is deliberate and desirable: the listener learns the HTTP
  surface is about to die, in the tick it dies. Deduplication of `(event, token)`
  inside the window is the app's job, where normalisation already lives.
- On the timeout branch (`:538-556`), `SWITCH_FAILED:ble` and
  `TRANSPORT:wifi_*` are emitted at `:548-549` with SSE live throughout and BLE
  having nobody. Correct as-is.

### 4.4 `lib/LogStreaming/` — generalise the ring, do not duplicate it

Rename `BleLogStreaming` to a transport-agnostic module behind a pluggable
emitter. **One ring, not two**, because the exclusivity invariant guarantees at
most one log consumer is ever live — a second ring would be 4096 B of `.bss`
that can never be concurrently useful. Three further reasons:

1. **The destructive drain is the design, not an accident.** `s_drainOneLine`
   advances `s_tail` unconditionally at `BleLogStreaming.cpp:203`. Two consumers
   over one destructive drain would each steal the other's lines.
   One-consumer-at-a-time makes the existing concurrency reasoning correct
   unchanged.
2. **The producer seam is already right.** `logger::setBleLogSink`
   (`Logger.cpp:359-365`) is a single function pointer read non-blockingly on
   the hot path. Rename to `setLogStreamSink`; nothing else in Logger changes.
3. **The busy handshake (`:132-152`) and the drop-oldest line-aligned eviction
   (`:390-408`) are the two hardest-won pieces of that file** and both are
   transport-independent. Duplicating them duplicates the bug surface.

```cpp
namespace logStreaming {
// false = could not send → the caller counts a drop, mirroring the
// notify()-failed branch at BleLogStreaming.cpp:255-266.
using LineEmitter = bool (*)(const char* line, size_t len);

// maxLineBytes replaces the hard-coded min(MTU,512)-3 at :165-171. The BLE
// emitter supplies min(mtu,512)-3; the SSE emitter supplies a fixed cap.
void attachEmitter(LineEmitter emitter, size_t maxLineBytes);

// COMPARE-AND-CLEAR, not an unconditional null store. See R5.
void detachEmitter(LineEmitter emitter);

void setStreamingEnabled(bool on);
}
```

`bleConnectivity::init()` (`BleConnectivity.cpp:362`) attaches the BLE emitter;
`httpServer::start()` attaches the SSE one. `clearStreamCharacteristic()`
becomes `detachEmitter(bleEmitter)`.

**The trailing `\n`.** SSE framing is `data: <payload>\n\n`, so a payload ending
in `\n` produces a spurious blank line — and `openapi.yaml:983-984` already
defines `LogStreamEvent` as "byte-for-byte the same JSON the BLE Log Stream
characteristic notifies (**minus the BLE trailing `\n`**)". The SSE emitter
strips it. **Do not touch the drain**: the trailing `\n` is a BLE contract
(`:208`). Stripping it in the emitter is what makes the "byte-for-byte" claim in
the HTTP contract literally true rather than aspirational.

Set `maxLineBytes` for SSE to `cfg::BLE_LOG_APP_BUFFER_MAX` (512,
`include/Config.h:424`) so the fragment-cap and truncate logic at `:165-171` is
untouched — it just reads its cap from a different source — and the drain task's
`lineBuf` (`:222`) keeps its current size.

**Recursion safety.** The current file is scrupulous — `serialOnlyLog`
(`:75-86`) and `s_recordDroppedLines` (`:93-102`) never call `LOG_*`, with the
reasoning at `:41-44` and `:90-92`. Three rules, to be written into the module
header:

1. **The SSE emitter must never call `LOG_*`.** Mirror `serialOnlyLog` exactly.
   An `events.send()` failure logged through `logger::log` recurses straight back
   into this ring.
2. **`logger::log` must never call the SSE emitter directly. Only the drain task
   may.** Emitting from inside `logger::log` would put a heap allocation and an
   lwIP write on *every log line on every task*, including the NimBLE host task
   and Core 1. The ring plus dedicated drain task is exactly the decoupling that
   prevents this — keep it, and say so in the header so nobody "optimises" it
   away.
3. **The async server's own logging is not a recursion path.** AsyncTCP and
   ESPAsyncWebServer use the Arduino core's `log_e`/`log_w`, which route to
   `ESP_LOGx`, not to `logger::log`. `-DCORE_DEBUG_LEVEL=4` makes them verbose on
   Serial but they never enter our ring. Confirm once by grepping the installed
   sources; if any of them ever routed through our Logger the design would be
   circular.

**Same drain task.** Reuse `log_ble_stream` (Core 0, 4096 B, prio 1,
`:295`), renamed `log_stream`. Do not spawn a second one. `events.send()`
allocates on the heap rather than the stack, so 4096 B should hold — add a
`uxTaskGetStackHighWaterMark(nullptr)` witness logged once per ~100 batches and
raise it only on evidence. The drain task is on Core 0 and `async_tcp` on Core 1,
so each line crosses cores once; that is exactly what `AsyncEventSource`'s
internal message queue is for.

**Calling `AsyncEventSource::send()` from a non-AsyncTCP task is the documented
pattern** — the upstream example calls it from `loop()`, which on ESP32 is
`loopTask`, a different FreeRTOS task from `async_tcp`. Internally `send` takes
the client-list lock, and each client's `_queueMessage` takes its own
message-queue lock before touching the `AsyncClient`; the ESP32Async AsyncTCP
fork wraps its `tcp_*` calls in the lwIP core lock, which is one of the concrete
things that fork fixed. So loopTask, the drain task and the photo task may all
call it, subject to: never from an ISR, and never while holding a lock an
AsyncTCP callback could also want (release the encode mutex first; never send
under `storage::SdLock`). **This is the one claim in this spec I would not ship
on documentation alone** — the soak test in §6 is its proof.

**Enabling the log feed.** There is no HTTP parity for Log Control
(`openapi.yaml:636-640`), so `s_bleStreaming` cannot be driven by an opcode on
this transport. Drive it from listener presence, which is the exact analogue of
the CCCD `onSubscribe` handler: **opt in with `GET /events?logs=1`**, keep a
counter, and drain only while the counter is > 0. One route and both event names
keeps the feature.md contract; a listener that never registered a `log_stream`
handler drops them at the app layer. The alternative — a second
`AsyncEventSource` at `/events/logs` — is cleaner per-listener but doubles the
connection count against a cap of 2.

### 4.5 Route migration — structure

**Static objects, never `new`/`delete`.** `HttpServer.cpp:22` + `:711` + `:747`
become:

```cpp
static AsyncWebServer   s_server(80);
static AsyncEventSource s_events("/events");
static bool             s_routesRegistered = false;
```

Three reasons, all load-bearing:

1. Deleting the server while AsyncTCP has in-flight callbacks on another core is
   a use-after-free class that simply cannot exist if you never delete.
2. `AsyncEventSource` clients hold pointers back into the handler.
3. **`AsyncWebServer::on()` appends.** `start()` runs on every Wi-Fi bring-up
   (`Transport.cpp:390`) and `stop()` on every teardown. Under the sync server
   each `start()` `new`'d a fresh object so re-registration was free; under async
   a wifi→ble→wifi cycle would register 12 routes twice. Hence
   `s_routesRegistered`.

Cost: the handler list stays resident in BLE-only mode. A few hundred bytes
against a 16 KB saving elsewhere.

`httpServer::stop()` gains three obligations:

```cpp
void stop() {
    if (!serverRunning) { return; }
    resolvePausedRequests(503, "server stopping");  // NEW — R2
    s_events.close();                               // NEW — drop SSE sockets
    logStreaming::detachEmitter(&sseLogEmitter);    // NEW
    s_server.end();
    serverRunning = false;
    s_uploadInFlight = false;                       // unchanged (:750-753)
}
```

`s_events.close()` matters most at `Transport.cpp:518`, one line before
`wifiManager::disconnect()` at `:521`: an SSE socket left half-open when the
radio goes away leaves the app hanging instead of reconnecting.

**CORS.** Replace `pServer->enableCORS(true)` (`:717`) with
`AsyncCorsMiddleware` (origin `*`; methods `GET, POST, PUT, OPTIONS`; headers
`Content-Type, If-None-Match`), plus:

```cpp
DefaultHeaders::Instance().addHeader("Access-Control-Expose-Headers", "X-Photo-Size, ETag");
```

**That last line fixes a pre-existing, app-visible bug.**
`include/Config.h:266-271` says the app's entire preview-substitution test is
`X-Photo-Size !== "preview"`, and `HttpServer.cpp:234-236` and `:364-367` go to
real trouble to make the header ride the 304 as well. But a browser cannot read
a non-simple response header cross-origin without
`Access-Control-Expose-Headers` — so on Expo web that header is currently
**invisible** and the substitution test always reads "full". Record it in
`negotiation.log` as a separate finding; it is not caused by this feature, only
uncovered and fixed by it.

Keep the `OPTIONS → 204` arm of `onNotFound` (`:695-699`) as belt-and-braces
even with the middleware: `:497-505` records a preflight the server 404'd making
the web switch "silently never fire", and that history justifies redundancy.
`collectHeaders` (`:720-721`) disappears — async keeps all request headers.

**`handleClient()` leaves `loop()`** (`HttpServer.cpp:760-764`,
`HttpServer.h:11`, `src/main.cpp:276`). The grace-window comment at
`Transport.cpp:708-710` — "loop() keeps calling `httpServer::handleClient()`
while we wait here, which is exactly what lets an in-flight response flush before
`stop()` deletes the WebServer" — goes stale, but the behaviour becomes free
since async flushes on its own task throughout `WIFI_TEARDOWN_GRACE_MS`.
**Update the comment; keep the window** — it is still needed for FINs and for
`s_wifiStoppedAtMs` (`:820-823`).

The AsyncTCP task is spawned by `AsyncServer::begin()`, not by a static
constructor, so it comes up inside `httpServer::start()` at `Transport.cpp:390`
— **after** `bleConnectivity::teardown()` and `disablePowerSave()`, never during
the coex-degraded handoff. Confirm once on the serial trace: "BLE torn down"
must still precede "HTTP server started".

### 4.6 Route migration — per route

| Route | Change |
|---|---|
| `GET /health` | Mechanical. |
| `GET /status` | Mechanical **except** the `storage::SdLock` at `:79`, which would now block the AsyncTCP task and stall every connection including the SSE keep-alive. Switch to `storage::sdFreeBytesCached()` (§4.3). |
| `POST /upload` | Biggest rewrite — see below. |
| `POST /bluetooth` | Register with **no body/upload callback**. The CORS-simple property is a *client-side* property (no `Content-Type` ⇒ no preflight) and is unaffected by the server rewrite. **Keep the comment at `:497-505` verbatim.** New hazard: the handler now writes `s_pendingSwitch` from `async_tcp` — see R3. |
| `POST /capture` | Deferred response — see below. |
| `GET /camera` | Mechanical. |
| `PUT /camera` | `pServer->arg("plain")` (`:633`) does not exist in async. Use `AsyncCallbackJsonWebHandler` (ships with the library, depends on ArduinoJson which is already a dep), `setMethod(HTTP_PUT)`, `setMaxContentLength(512)`. It removes a whole class of partial-body accumulation bugs and hands over a parsed `JsonVariant`, so the loop at `:643-666` transplants unchanged. |
| `POST /sleep` | Shape unchanged — the backend only records and `loop()` runs the sequence. "RESPOND FIRST, SLEEP LATER" (`:579-585`) becomes *more* true: async guarantees the response is queued before anything else runs. `s_shutdownRequest` gains a second writing task — R3. |
| `GET /photos/{id}` | The delicate one — see below. |
| `GET /photos` | Unchanged semantics: the empty-suffix case `photoStore::parseId` rejects. |
| `GET /perftest` | Pattern is generated (`:465-467`), so fill the library's buffer directly. With `/photos` also off it, `s_txChunk` is referenced by nothing. |
| `onNotFound` | Covered in §4.5. |

**`POST /upload`** — `server.on("/upload", HTTP_POST, onComplete, onChunk, onBody)`:

- Multipart arrives via `onChunk(request, filename, index, data, len, final)`;
  `index == 0` is `UPLOAD_FILE_START`, `final` is `UPLOAD_FILE_END`.
- `application/octet-stream` arrives via `onBody(request, data, len, index,
  total)`. **These are two distinct callbacks in async**, where `WebServer`
  funnels both through one `HTTPUpload` machine today. Both must drive one shared
  state machine.
- There is **no `UPLOAD_FILE_ABORTED`**; the abort branch at `:201-219` moves to
  `request->onDisconnect(...)`.
- **The sharp, silent regression:** `static File uploadFile` / `static String
  uploadPath` (`:105-108`) were safe because "the sync WebServer serves one
  connection at a time". Two concurrent uploads would now interleave into the
  same `File` handle. `isUploading()` (`:782-786`) already *asserts* single-upload
  semantics — it must now **enforce** them, rejecting a second upload with 409
  before any SD work. Structurally impossible before; trivially possible now.

**`POST /capture`** — today `handleHttpCaptureRequest`
(`CommandSurface.cpp:363-386`) blocks up to `cfg::HTTP_CAPTURE_WAIT_TIMEOUT_MS`
(6000) in 500 ms watchdog-fed slices inside `capture::request`
(`CaptureService.cpp:262-276`). That must not happen on `async_tcp`. Design:

1. Run the existing gate (`isInFlight() || isQueued()` → 409), then
   `capture::resetLastResult()`, then `capture::request(/*waitForDone=*/false)`.
2. `request->pause()`, store the `AsyncWebServerRequestPtr` plus a deadline in a
   **single-slot** pending table, return without sending.
3. `loop()` — beside `capture::processPending()` at `src/main.cpp:289` — polls
   the slot. When `!capture::isInFlight()`, resolve from loopTask with
   `200 {"id": …}` or `503 CAPTURE_FAILED` using `capture::lastOk()` /
   `lastId()` exactly as today.
4. On deadline expiry: `503 CAPTURE_FAILED`, identical semantics to
   `CommandSurface.cpp:378-383`, minus the loopTask stall.

A single slot suffices because the in-flight gate rejects concurrent captures.

**Do not change `HTTP_CAPTURE_WAIT_TIMEOUT_MS` in this feature.** Its 6 s value
was justified at `Config.h:558-568` by "this wait runs inside
`WebServer::handleClient()` on loopTask, so every other TCP request is starved
for its whole duration" — which becomes false. Keep 6 s, **rewrite the comment**,
and note the relaxation as follow-up so it lands with its own bench evidence.

**`GET /photos/{id}`** (`:277-441`):

- Route via `s_server.on("/photos/{id}", HTTP_GET, …)` + `request->pathArg(0)`,
  replacing `UriBraces` (`:731`), which is a sync-WebServer type.
- Use `request->beginResponse(contentType, expected, callback)` — the
  **content-length-known** variant, since `expected` is already computed at
  `:351`; it preserves `Content-Length` instead of switching to chunked. The
  callback receives `(uint8_t* buffer, size_t maxLen, size_t index)` and
  `file.read(buffer, maxLen)` writes **straight into the library's buffer**.
  **`s_txChunk` is deleted: −16 384 B of `.bss`**, no shared state, no race, and
  the "one connection at a time" premise at `:35-41` no longer needs to hold.
- Cost: `maxLen` will typically be lwIP's SND_BUF (~5.7 KB per `:38-41`), so the
  16 KB SD-batching rationale at `Config.h:217-222` is lost. **Measure with
  `GET /perftest` before compensating** — that is precisely what it exists for
  (`:443-447`). If the delta is material, add a per-response 16 KB read-ahead in
  **PSRAM** (`ps_malloc`), captured by the response lambda and freed in
  `onDisconnect`: PSRAM is outside the RAM budget and per-response allocation
  keeps multi-connection safety.
- **Keep the per-chunk SD lock** (`:405-413`). The rationale at `:377-382` —
  never hold the card across socket writes so back-pressure stays off the bus —
  is unchanged and now stronger, since a wedged client cannot stall the callback
  at all. But **the failure branch changes meaning**: returning 0 from a callback
  means *end of body*, which under a known `Content-Length` hands the client a
  truncated JPEG with a correct length header. **Return `RESPONSE_TRY_AGAIN`**;
  if the pinned version lacks it, `request->abort()` is the honest fallback — a
  connection reset beats silent truncation, and today's code truncates anyway, so
  either is a strict improvement.
- **Remove `esp_task_wdt_reset()` (`:397`).** With `USE_WDT=0` the call returns
  `ESP_ERR_NOT_FOUND` — harmless but meaningless — and the hazard it guarded is
  designed out (`:393-396`).
- **`HTTP_TRANSFER_DEADLINE_MS`: keep, but re-purpose.** Its stated rationale
  (`Config.h:225-231`) evaporates; its new job is bounding resources, since a
  wedged client holds an open `File` and an lwIP PCB. Enforce it from inside the
  chunk callback via a captured start time and **rewrite the comment** — leaving
  the old rationale would lead the next reader to delete the constant.
- **The `File` handle now outlives the handler** (captured by the lambda). Close
  it on the final chunk **and** in `request->onDisconnect()`. Today `:423-426`
  closes it unconditionally after the loop; a leaked handle across a client abort
  is a genuinely new failure mode.
- **The preview ladder's bounded wait** — `previewStore::waitFor(id,
  cfg::HTTP_PREVIEW_WAIT_TIMEOUT_MS)` at `:309`, up to 1500 ms — **must not run
  on `async_tcp`**. Use the same `pause()` / loop-resolve machinery as
  `POST /capture`: `loop()` polls `previewStore::isGenerating(id)` and resumes
  when it clears or the budget elapses. Behaviour is preserved exactly, including
  the "tiers before the mount check" property at `:299-302`. The invariant at
  `:306-307` — "Reachable only while a generation for THIS id is in flight, so at
  most one request can ever be waiting" — is what makes a single-slot table
  sufficient for both users.
  *Rejected alternative:* dropping the wait and falling through to tiers 1/2/3.
  It loses the sub-second picture the comment at `:304-307` says it buys, and
  silently changes what `test_preview_time_to_first_picture.py` measures.
- **`sendPreview` (`:231-275`)** is pure PSRAM with no SD, which is what lets a
  cached preview be served while USB MSC owns the card (`:229-230`). It becomes a
  callback response that `memcpy`s from `preview.data`, with
  `previewStore::release(preview)` moved into `onDisconnect`. **Do not use the
  raw-pointer `beginResponse` overload** — whether it copies is version-dependent
  and this is *pinned* memory that must outlive the transfer. A preview handle
  leaked across an aborted transfer is a new leak of pinned PSRAM; make the
  release explicit and unconditional.

### 4.7 SSE specifics

- Route `/events`, `AsyncEventSource`, event names `status` and `log_stream`.
- `Access-Control-Allow-Origin: *` on the event-stream response, via
  `DefaultHeaders`.
- **Cap listeners at 2.** Reject the third in `onConnect` with `client->close()`.
  The app opens one per screen and a browser reload can leak one until TCP
  keep-alive reaps it. **An unbounded per-listener message queue on a stalled
  listener is the only way this feature can OOM the device** — hence also
  `SSE_MAX_QUEUED_MESSAGES=8`. This is the "wedged-consumer close policy nobody
  wrote" that the original SSE rejection correctly complained about.
- **Keep-alive:** confirm whether the pinned `AsyncEventSource` emits its own
  periodic ping. If not, send a `status` heartbeat from `loop()` every 15 s.
  That is the same tick that carries `storage_free` (§4.3), so the two
  requirements collapse into one.

### 4.8 Contract changes

- `contracts/http/openapi.yaml`: add `GET /events` (`text/event-stream`), the
  `logs` query parameter, both event names, the `onConnect` snapshot, the
  heartbeat and the listener cap. New `StatusEvent` schema
  `{ event, value|null, token, timestamp, storage_free? }`. **`log_stream`
  reuses `LogStreamEvent` (`:980-1036`) unchanged** — that reuse is what makes
  the existing "byte-for-byte" wording literally true. Lint constraints:
  kebab-case path and a mandatory `description` (`contracts/.spectral.yaml`).
- `contracts/ble/gatt-profile.yaml`: **no wire change.** Add a normative comment
  stating that the Status token vocabulary is the canonical form, that the SSE
  payload is a projection of it, and the first-`:` split rule.

### 4.9 RAM budget

| Item | Δ |
|---|---|
| `s_txChunk` deleted (`HttpServer.cpp:42`) | **−16 384 B `.bss`** |
| EventBus encode buffer | +1 024 B `.bss` |
| Log ring | **±0** — reused, not duplicated |
| `async_tcp` task stack | +8 192 B heap |
| AsyncTCP event queue (64) | +256 B + transient ~32 B/event |
| `AsyncWebServer` + 12 handlers | ~+1.5 KB heap |
| `AsyncEventSource` handler | ~+128 B heap |
| Per SSE listener (cap 2) | **~3 KB heap each** |
| Sync `WebServer` removed | −(object + per-request client and parse buffers, ~2-4 KB transient) |

**Net: roughly flat to −10 KB** at the 2-listener cap, against a ≤512 KB
per-feature budget. Not close to a constraint.

### 4.10 Risk register

- **R1 — the panic watchdog stays armed through the deep-sleep teardown.**
  `power::configureWatchdogForConnectivity()` (`src/PowerSession.cpp:126-147`)
  unsubscribes both idle tasks, arms `esp_task_wdt_init(30, panic=true)` and
  subscribes loopTask; `releaseWatchdogForShutdown()` (`:152-154`) then calls
  `esp_task_wdt_delete(nullptr)` **and `esp_task_wdt_deinit()`** before the
  pre-sleep teardown that legitimately blocks past the budget. If `async_tcp`
  self-subscribed at `begin()`, the deinit **fails with subscribers still
  registered** and the 30 s panic watchdog stays live through
  `bleConnectivity::teardown()`'s `delay(BLE_NOTIFY_FLUSH_MS)` (1200 ms) and the
  SD drain. That is a panic reboot on the sleep path, and **it will present as a
  random reboot rather than a config bug**.
  Mitigation: `-DCONFIG_ASYNC_TCP_USE_WDT=0`. **Verify with the `SLEEP` E2E, not
  by reading the header.**
- **R2 — a paused request outliving `httpServer::stop()`**, which runs
  mid-switch at `Transport.cpp:518`, from `shutdownWifiSurface` at `:661`, from
  the BLE-central-gone teardown at `:193`, and pre-sleep. Mitigation:
  `resolvePausedRequests(503)` before `s_server.end()` (§4.5).
- **R3 — `volatile` state gains a writer on a second core.** All of these were
  single-writer-on-loopTask-or-NimBLE-host and are now also touched from
  `async_tcp` on Core 1: `s_pendingSwitch` (`Transport.cpp:132`),
  `s_captureRequested` / `s_captureInFlight` / `s_captureBlocked`
  (`CaptureService.cpp:28-32`), `s_shutdownRequest` (`PowerSession.cpp:30`),
  `s_uploadInFlight` (`HttpServer.cpp:27`). Mitigation: upgrade to
  `std::atomic`. The repo already made this exact call once, with the reasoning
  written at `Transport.cpp:40-45` — "a cross-core torn/reordered store is
  exactly the failure volatile does not rule out". Cite it.
- **R4 — `async_tcp` on Core 0 would preempt the coex window.** At priority 10 it
  outranks loopTask (1) and can preempt the NimBLE host task inside the
  `SWITCH:ble` window (`Transport.cpp:494-511`) — the window whose entire
  justification is measured coex starvation. Mitigation:
  `CONFIG_ASYNC_TCP_RUNNING_CORE=1`.
- **R5 — BLE teardown silently killing a live SSE log feed.**
  `bleConnectivity::teardown()` calls `clearStreamCharacteristic()` at
  `BleConnectivity.cpp:432`. If that becomes an unconditional emitter clear, the
  `SWITCH:ble` **timeout** path (`Transport.cpp:550`) kills SSE log streaming on
  a Wi-Fi link that was never touched — and does it silently. Mitigation:
  compare-and-clear `detachEmitter`, with the `s_streamBusy` quiesce
  (`:145-151`) running only when the CAS succeeded.
- **R6 — `CONNECTED:` / `WIFI_READY:` / `TRANSPORT:wifi_*` structurally
  unreachable over SSE** (§4.3). Mitigation: the `onConnect` snapshot. **Do not
  reorder `finalizeWifiBringUp`.**
- **R7 — `camera::applySettings()` gains a third caller on a second core.**
  Called today from loopTask (`HttpServer.cpp:668`) and the NimBLE host task
  (`CommandSurface.cpp:173`); `async_tcp` makes three, across two cores, over
  SCCB/I2C. Mitigation: check whether `CameraHandler` serialises internally; add
  a mutex if not. Independent of SSE, but surfaced by it.
- **R8 — SSE keep-alive** (§4.7).
- **R9 — throughput regression on `GET /photos`** (§4.6). Mitigation: measure
  with `/perftest`; PSRAM read-ahead is the fallback, not the default.

## 5. Commit Plan

1. `chore(esp32): pin the async web server dependencies` — add
   `ESP32Async/AsyncTCP` and `ESP32Async/ESPAsyncWebServer` with the core
   affinity, stack size and `USE_WDT=0` build flags, no consumer yet.
2. `refactor(esp32): make the cross-task flags atomic` — upgrade
   `s_pendingSwitch`, the three capture flags, `s_shutdownRequest` and
   `s_uploadInFlight` from `volatile` to `std::atomic` ahead of the new writer
   task.
3. `feat(esp32): add the event bus notification fan-out` — new `lib/EventBus/`
   with the token-to-JSON encoder, the typed wrappers, the separate photo-result
   seam and the injected sinks, with no call site moved yet.
4. `refactor(esp32): publish notifications through the event bus` — migrate every
   `bleConnectivity::notifyX` call in `Transport.cpp`, `CommandSurface.cpp`,
   `CaptureService.cpp` and `PowerSession.cpp`, leaving the `LOG_REFUSED_MTU`
   carve-out on BLE.
5. `refactor(esp32): make log streaming transport-agnostic` — rename
   `BleLogStreaming` to `lib/LogStreaming` behind a pluggable line emitter with
   compare-and-clear detach, keeping one ring, the drop-oldest policy and the
   busy handshake.
6. `feat(esp32): cache the SD free space off the HTTP path` — add
   `storage::sdFreeBytesCached()` refreshed on loopTask so no request handler
   ever waits on the card lock.
7. `feat(esp32): serve the routes on ESPAsyncWebServer` — move all twelve routes
   onto a static `AsyncWebServer`, drop `handleClient()` from `loop()`, delete
   `s_txChunk`, add the CORS middleware and `Access-Control-Expose-Headers`.
8. `feat(esp32): defer the slow responses to loop()` — pause and resume
   `POST /capture` and the preview-ladder wait so no handler blocks the AsyncTCP
   task.
9. `feat(esp32): push device events over SSE on /events` — register the
   `AsyncEventSource`, wire the connect snapshot, the `status` and `log_stream`
   emitters, the listener cap and the heartbeat.
10. `feat(contracts): add the device event stream surface` — `GET /events` and
    `StatusEvent` in the OpenAPI, the canonical-form comment in the GATT profile.
11. `test(esp32): cover the async surface and the dual fan-out` — Unity seam
    tests plus the E2E witnesses below.
12. `docs(esp32): record the async migration and its ordering rules` — update
    this spec, the stale `handleClient()` comment at `Transport.cpp:708-710`, and
    the `HTTP_TRANSFER_DEADLINE_MS` and `HTTP_CAPTURE_WAIT_TIMEOUT_MS` rationales
    in `include/Config.h`.

## 6. E2E Test Plan

**Unity (`tests/unit/`).** New `test_event_bus`: the token-to-JSON encoding
table, **including a `NETWORKS:` payload with a `"` and a `\` in an SSID**; the
null-sink no-op; the photo-result seam. Extend `test_http_server` to prove
`start(); start();` registers routes exactly once. Move
`test_ble_connectivity`'s log-streaming assertions onto `logStreaming`.

**Wokwi-serial (`-m 'not bleak and not usb_msc'`).** No radio, so this tier is a
build/boot regression gate plus: the drain task idles safely with no emitter
attached, and EventBus with no sinks is a no-op.

**bleak / real hardware (`-m bleak`).**

### `tests/e2e/01_system_ready/test_events_snapshot_on_connect.py`
- **User Story**: as the app, when I attach to the event stream I am told where
  the device stands without asking.
- **Steps**: bring the device up on Wi-Fi; open `/events`.
- **Assertions**: a `status` event arrives within 1 s carrying
  `TRANSPORT:wifi_sta` and `storage_free`; no device state changed.

### `tests/e2e/02_nominal_capture/test_events_photo_matches_ble_token.py`
- **User Story**: a photo taken on Wi-Fi is announced exactly as it is on
  Bluetooth. **This is the parity assertion.**
- **Steps**: attach `/events`; `POST /capture`.
- **Assertions**: the event's `token` is `PHOTO:<id>` and its `value` equals the
  id in the 200 body.

### `tests/e2e/02_nominal_capture/test_log_stream_over_sse.py`
- **User Story**: the log feed works on Wi-Fi.
- **Steps**: attach `/events?logs=1`; run a capture loop for 5 minutes.
- **Assertions**: payloads validate against `LogStreamEvent` and carry **no**
  trailing `\n`; no `LoadProhibited`, no heap corruption, no reboot. **This soak
  is the cross-task `AsyncEventSource::send()` safety proof of §4.4.**

### `tests/e2e/03_robustness_and_limits/test_events_closed_on_switch_success.py`
- **User Story**: the app learns it is switching before the link goes away.
- **Steps**: attach `/events`; `POST /bluetooth`; connect a central.
- **Assertions**: `TRANSPORT:ble` is the **last** SSE event, then the stream
  closes. This is `Transport.cpp:517-518` observed on the wire.

### `tests/e2e/03_robustness_and_limits/test_events_survive_switch_timeout.py`
- **User Story**: a failed switch leaves me exactly where I was.
- **Steps**: extend `test_switch_ble_timeout_keeps_wifi.py` with an SSE listener.
- **Assertions**: `SWITCHING:ble` arrives, then `SWITCH_FAILED:ble` and
  `TRANSPORT:wifi_sta`; the SSE socket survives. Also the R5 witness.

### `tests/e2e/03_robustness_and_limits/test_sleep_after_async_server.py`
- **User Story**: sleeping still works with a listener attached. **R1 witness.**
- **Steps**: attach `/events`; `POST /sleep`.
- **Assertions**: serial reaches `Entering deep sleep`; no `Task watchdog`, no
  panic reboot.

### `tests/e2e/03_robustness_and_limits/test_photo_stream_concurrent.py`
- **User Story**: two things can talk to the device at once. **New capability.**
- **Steps**: two simultaneous `GET /photos/{id}`.
- **Assertions**: both complete with correct byte counts. Impossible on the sync
  server; this is the `s_txChunk` race designed out.

### `tests/e2e/03_robustness_and_limits/test_wedged_client_no_watchdog.py`
- **User Story**: one bad client cannot take the device down.
- **Steps**: open `GET /photos/{id}` and stop reading.
- **Assertions**: `/health` answers throughout; no `Task watchdog` on serial.
  This is the hazard at `HttpServer.cpp:393-396`, now designed out rather than
  fed.

### `tests/e2e/03_robustness_and_limits/test_preview_wait_is_bounded.py` (amended)
- **Tighten the `/health` budget from 5 s to 500 ms** rather than deleting the
  test. Its docstring currently documents the stall instead of pretending it does
  not exist; under the deferred wait the stall is gone, and the test becomes the
  witness that the deferral works.

**Must pass unchanged** — they are the contract on exactly the header, ETag and
tier behaviour the response-object rewrite touches:
`test_preview_route_accepts_size.py`, `test_preview_and_full_etags_differ.py`,
`test_preview_served_during_usb_msc.py`, `test_preview_falls_back_to_full.py`,
`test_preview_lru_and_thumb_tiers.py`, `test_switch_busy_during_capture.py`.

Run `./test.sh all` and `./test.sh e2e` and record results in `negotiation.log`
as `tested:` and `e2e_tested:` lines.

**CI note.** `./test.sh` runs `pio check --skip-packages`, which excludes
`lib_deps` — so the new libraries are not linted, but `lib/EventBus/` and
`lib/LogStreaming/` are, under `bugprone-*,modernize-*,performance-*`. The
`wokwi` env builds with `-Werror`, so **keep the async headers out of any file
that env compiles** (or include them with `-isystem`); a single warning from
`<ESPAsyncWebServer.h>` fails the build.

## 7. Examples

- `esp32-s3/examples/Esp32-CamWebsocket` — the repo's reference for a push
  channel over Wi-Fi from this board. **Reference only: no WebSocket is added
  here**, and the same disclaimer appears in
  `features/2026-08-02-1519-363dbdf5-remote-photo/esp32_spec.md:723` and
  `features/2026-08-22-2355-855c85cb-fast-photo-preview/esp32_spec.md:1562`.
  Relevant for how it structures a long-lived connection beside the camera task.
- `esp32-s3/lib/BleConnectivity/BleConnectivity.cpp:37-79` — the `NotifyGate`
  lock-free teardown gate. The pattern the EventBus sinks must not break, and the
  worked example of why a mutex was rejected here.
- `esp32-s3/lib/BleConnectivity/BleLogStreaming.cpp:132-152` — the `s_streamBusy`
  compare-and-quiesce handshake, which §4.4 generalises rather than reinvents.
- `esp32-s3/lib/Logger/Logger.cpp:11-16, 71-100, 355-365` — the function-pointer
  sink that keeps NimBLE out of the Logger compile path (the model for the
  EventBus sinks), and the bounded JSON escaper the token encoder copies.
- `esp32-s3/src/Transport.cpp:40-45` — the recorded argument for `std::atomic`
  over `volatile` on cross-core state; R3 is the same argument applied again.
- `esp32-s3/src/Transport.cpp:490-561` — the `SWITCH:ble` coexistence window,
  the one place both radios are legitimately live.
- `esp32-s3/lib/HttpServer/HttpServer.cpp:277-441` — the current photo streaming
  handler, including the per-chunk SD lock and the 4-tier preview ladder that
  §4.6 must preserve behaviourally.
- `features/2026-08-02-1830-52f27a19-core-affinity-split/esp32_spec.md:38-42,
  263-270` — the prior rejection of SSE on firmware grounds, and the
  wedged-consumer gap §4.7 closes.
- `contracts/http/openapi.yaml:624-683, 980-1036` — the ratified `GET /logs`
  surface this feature deliberately leaves unimplemented, and the
  `LogStreamEvent` schema the SSE log feed reuses verbatim.
