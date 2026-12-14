---
id: 2026-12-13-1158-8daf58b1-poc-battery
title: PoC battery monitoring and charging indication
spec: esp32
status: agreed
objection_count: 0
---

# ESP32 Review

## 1. Verdict

Feasible with bounded shared-bus access, an explicitly estimated battery model,
and a separate battery-only wake path. Hardware charging remains autonomous.
The implementation must not infer USB presence from rising voltage, initialize
camera/storage/radios on timer probes, or keep those services running merely to
blink white. Physical accuracy, board revision and charger polarity remain bench
validation items; they are not established by host or Wokwi tests.

## 2. Active Objections

None.

## 3. Resolved Objections

The physical findings in §4.8 invalidated the initial HIGH-to-charging assumption.
The revised contract permits numeric U and describes C/N as estimates with expiring
evidence; the orchestrator approved the provisional 39 mV / two 5 s (now 3 s) buckets /
90 s policy. Other hardware/lifecycle constraints remain applicable.
No technical content needed moving from `feature.md`.

## 4. Implementation Plan

### 4.1 Modules and boundaries

- Add `esp32-s3/lib/BatteryModel/BatteryModel.{h,cpp}`: portable fixed-size
  estimator, ADC conversion, state/LED/sleep policy and bounded wire formatter.
  No Arduino, I2C, FreeRTOS or radio dependency. Public state uses `enum class`.
- Add `esp32-s3/lib/BatteryMonitor/BatteryMonitor.{h,cpp}`: one-second sampling,
  atomic cached snapshot, ten-second publication and retained estimator state.
  Hardware reads happen only on loopTask or the early timer-probe path.
- Add portable `lib/CaptureGate/CaptureGate.h` for atomic intake and complete
  worker/frame ownership, and `lib/CooperativeWait/` for the optional ten-ms
  owner-checked battery/LED pump used by existing blocking waits.
- Extend `lib/PocHardware` with battery reads, EXIO-preserving camera power-down
  control and a shared recursive bus guard. Other targets expose harmless stubs.
  Keep adapter additions compatible in shape with `setCameraPower(bool)` in the
  separate uncommitted main-checkout work; do not copy/import that work.
- Extend `lib/CameraHandler/CameraHandler.{h,cpp}`, `CameraReal.cpp` and
  `CameraMock.cpp` with idempotent shutdown and guarded SCCB access. Extend
  `src/PowerSession.{h,cpp}` and `src/main.cpp` for early probes/monitoring.
- Extend `lib/RgbLed`, `lib/BleConnectivity/BleCommandParser.{h,cpp}`,
  `lib/EventBus`, `lib/HttpServer`, and `src/CommandSurface.cpp` for indication
  and the contract surface. Add host tests in `esp32-s3/tests/` and Unity suites
  in `esp32-s3/tests/unit/`. No UI or contract edits belong to this implementation.

### 4.2 Hardware, conversion and I2C exclusion

PoC bus is I2C0, SDA8/SCL7 at the existing 400 kHz; CH32 address 0x24 and RTC
address 0x51. Read register 0x06 as two bytes, little-endian ADC counts 0..1023.
Reject short reads, transport errors, counts outside that range and converted
voltages outside 2500..4500 mV. Do not mask malformed counts into range.
The nominal integer conversion is `(raw * 9900U + 511U) / 1023U`: V1.1 uses
3.3 V reference and a 200 kOhm / 100 kOhm divider. Keep reference/divider constants
named and documented as nominal; compare with a multimeter before claiming
accuracy. This is the CH32 ADC, not an ESP32 analog pin.

Read EXIO register 0x04, bit7, as charge indication. Configure only bit7 input
using a read/modify/write of direction register 0x02, preserving every other bit.
The V1.1 Q1 inverter maps STAT low to CHG_DET high. This is only an electrical
mapping, not a sufficient charging verdict: physical testing found HIGH also
with USB removed. R43/LED3 are fed from VBAT on the published schematic, not
VBUS; the exact STAT/LED/Q1 behavior with VIN absent is not yet measured.
Preserve the raw signal as evidence and apply §4.8 before publishing a state. BAT_EN must never be toggled for a
sample. A genuine normal boot calls ensureBatteryPower before slow initialization
to assert EXIO5 BAT_EN high once if needed, preserving output latch/directions
and checking readback. An already high latch causes no repeated writes. Timer-only
probes never call that boot latch helper; subsequent writes preserve BAT_EN. No default expander reset or blanket output write is allowed.
For camera shutdown use EXIO3 CAM_PWDN high, read/modify/write the output latch
register 0x03 (not the potentially different input level register) and preserve
all unrelated directions/levels including SD D3, BAT_EN, audio and LCD controls.
Retain existing settled writes/readback/retry behavior (10 ms, three attempts).
Restore CAM_PWDN low before a genuine camera initialization.

Create the shared recursive mutex before starting tasks. Every PocHardware
multi-transaction read/write sequence, camera initialization/deinitialization,
`readSceneStats`, sensor profile/settings writes and automatic low-light writes
must hold the same guard. Protect an entire SCCB register read/write sequence,
including bank-selection sequences. Do not hold it across frame waits, JPEG
processing, SD writes, callbacks or radio notifications. Battery acquisition is
bounded to 20 ms for the guard and a 50 ms Wire transaction timeout; failure
produces unknown, never a blocked camera/radio task. Camera paths take a bounded
larger lock budget and report failure/skip optional metering on lock failure.
Use RAII for release on every return path; no I2C or allocations in ISRs.

Pin audit: RGB2/5/1, shutter6 and held return3 are distinct from I2C7/8;
SD16/43/44; camera38/21/39/40/42/46/48/47/45/17/18/41; USB19/20.
PoC RGB and shutter/return pins are within the ESP32-S3 RTC-capable 0..21 bank.
No SPI/I2S interface or extra GPIO is added. Existing LEDC channels4/5/6 remain
separate from camera timer/channel0. Dev pin mapping stays unchanged.

### 4.3 Estimator and consistency

Start with unknown on supported hardware and unsupported on Dev/Wokwi. A valid
hardware sample requires valid voltage and successfully read charger indication.
An invalid sample publishes U with both numbers absent, clears evidence and removes
the battery overlay. Valid but ambiguous evidence publishes U with both numbers
present. Recovery seeds a fresh filter; unavailable data never becomes 0% or 100%.

Use a five-entry median voltage filter (available entries during startup).
Debounce the raw indication with two observations. HIGH alone is ambiguous;
use the bounded persistent-step inference in §4.8 for C/N. A stable plateau
never refreshes C/N confidence. LOW with filtered voltage >=4150 mV starts a
full candidate: require 30 seconds with max-minus-min <=30 mV. Invalid data,
HIGH or lower voltage clears the candidate. Keep already estimated full at
>=4100 mV despite an ambiguous HIGH; a qualified charging rise or filtered
voltage below 4100 revises it. A newly booted full disconnected battery can
qualify from LOW/high/stable evidence. A gap >15 seconds clears observation
history rather than inventing continuity; ten-second timer probes remain valid.
No fixed charge-detection deadline is guaranteed.

Initial approximate percent knots `(mV,%)`: (3300,0), (3600,10), (3700,25),
(3800,45), (3900,65), (4000,80), (4100,92), (4200,100). Piecewise integer linear
interpolation clamps to 0..100. Below/above the knots but inside the valid
measurement range remains a valid estimate. Use filtered voltage for percent;
full state does not fabricate a voltage. Rising or stable voltage is never a USB
flag. Tune only with bench
evidence; record changed coefficients here.

Bench revision 2026-12-14 (operator trial + BLE raw-register capture):
- EXIO input stays `0xA4` (CHG_DET bit7 HIGH) with the board CHG LED lit or
  dark, USB present or absent; CH32 registers 0x00..0x05 and 0x07..0x09 never
  change. The CHG LED is not readable without added wiring. Consequently the
  LOW-gated estimated-full path cannot trigger on this fitted board.
- Observed plug step about +90..+100 mV, unplug step about -48 mV.
- Buckets shortened from 5 s to 3 s: replayed bench trace detects unplug in
  7 s and replug in 6 s (previously 12..30 s) with no plateau false positive.
- Published percent is smoothed: at most one point per 5 s toward the target.
- A qualified rise opens a plug context: target is
  `max(floor, percent(mv - riseStep))`, where floor starts at
  `max(percent(reference), shown level)` and is monotone, so the level does not
  jump with the charger offset nor fall while plugged. A qualified fall ends the
  context; raw percent resumes. Load invalidation (`clearEvidence`) keeps full,
  plug context and smoothed level. A boot while plugged has no known step: raw
  percent is shown until the first unplug. RTC layout version BAT2 -> BAT3.

Bench revision 2026-12-14 (second pass, user decisions):
- RGB polarity: the fitted KY-016 is common anode; `poc` envs define
  `RGB_LED_COMMON_ANODE`. `prepareForSleep` presets the off level before
  `ledcDetachPin`; sleep probes with nothing to show never touch the pads.
- LED cue (`battery::ledCue`): Charging -> sinusoidal dip of the requested
  colour to dark over 1.5 s every 4 s (white rise when the state is Off);
  Low (<15 %, not charging) -> same envelope towards red; None otherwise.
  SelfTestFail and SleepFade are never overridden. Sleep holds the LED dark.
- C holds while the plug context lasts (ended by a qualified fall, an invalid
  reading or a cold boot); load invalidation keeps it. N still expires (90 s).
- Sleep: EXT1 button plus a 30 s timer. A probe samples once and sleeps unless
  C (light standby, white breath, 1 Hz samples) or a due low breath (every 4th
  probe, 1.6 s awake). Gap reset 15 s -> 45 s, reference window 30 s -> 65 s;
  full qualification still needs samples <= 15 s apart. Button wakes keep the
  RTC history; only a cold boot resets it.
- ADC full scale calibrated 9900 -> 10181 mV (multimeter 4170 mV vs nominal
  ~4055 mV at 419 counts; single-point gain assumption).
- Full estimate: inside a plug context, `climbHighMv` tracks climbs > 20 mV;
  F once filtered voltage >= 4150 mV and 30 min passed since the last climb;
  F shows 100 %, clears below 4100 mV or on a new qualified rise. The LOW-gated
  path remains but cannot trigger on this board. RTC layout BAT3 -> BAT4.

Sampler/model state is single-writer. Pack the externally visible snapshot into
one `std::atomic<uint32_t>` (voltage, percent and enum including invalid states),
with one load per getter: HTTP, BLE and LED consumers cannot read torn combinations
of level/state/voltage. Decode to a value object; never return a shared mutable
buffer. Do not use volatile as synchronization. Publish outside hardware locks.
At most one changed notification per second, plus the ten-second awake heartbeat;
GET_BATTERY replies immediately from cache. A task-owner-checked optional CooperativeWait pump slices existing scan notify,
BLE flush and shutdown/drain waits into at most ten-millisecond yields; the pump
only samples/updates LED and never publishes, recurses into services or adds a task.
Sampling/publication do not call
power::noteActivity: an autonomous heartbeat cannot keep the device awake.

### 4.4 Transport surface

Use existing Baby Control service `a1b2c3d4-1234-5678-9abc-def012345678`, Command
`a1b2c3d4-1234-5678-9abc-def012345679` and Status
`a1b2c3d4-1234-5678-9abc-def01234567a` as defined in the GATT profile. Add bare `GET_BATTERY` parsing; reject
arguments/prefix variants. Reply through EventBus using
`BATTERY:<mv>,<pct>,<C|N|F|U|X>`. Unsupported and unavailable readings serialize
-1,-1; valid but ambiguous readings serialize their numeric pair with U. Buffer
21 bytes including NUL suffices for `BATTERY:4500,100,F`; never send truncation.
No new characteristic, MTU increase, credentials or plaintext secret is added.

`GET /battery` returns exactly the four BatteryStatus fields through the same
cached value. All states return HTTP200. Unsupported/unavailable measurements
use two nulls; ambiguous charge evidence preserves both valid numbers with unknown. Add an injected provider to HttpServer rather than a
link-time src dependency so Unity suites still link. The SSE EventBus uses the
identical token and existing JSON encoder. The app obtains the initial reading
on demand; ordinary STATUS and SSE transport snapshots retain existing semantics.
No hardware acquisition occurs in NimBLE or AsyncTCP callbacks. Notifications
must self-gate on existing sinks during teardown. Never wait for HTTP completion
while BLE is connected: existing coexistence transition rules retain control.

### 4.5 LED priority and retention

Store the ordinary lifecycle state separately from a battery overlay. A loopTask-only
battery-state setter must not manipulate channels from a radio callback. On
loopTask, render priority: startup critical red > charging white blink > full
white > ordinary state/command flash. Charging is 500 ms white/500 ms off using
unsigned elapsed-time arithmetic, independent of sample interval. Unchanged
samples must not restart blink phase. Overlay removal restores the latest
ordinary connection state, including changes made while hidden. A command flash
must not briefly break charging/full white. Startup failure still blinks red. On PoC, after the critical startup error
sequence, retain battery monitoring without attempting photos from the failed
camera; do not strand charge monitoring behind the existing infinite halt. A
normal user restart can retry the failed service; a timer-only wake skips its
initialization entirely.

Extend sleep preparation to hold either logical white or off. Detach PWM, write
all three static levels with existing common-anode/cathode conversion and enable
GPIO hold/deep-sleep hold. Never depend on LEDC clocks during deep sleep. On the
early timer path retain the prior pad holds until the new battery decision is
known, avoiding a dark flash on every full-state probe. Release holds only after
programming the target static levels, or when initializing genuine awake PWM.
Continue to hold the shutter return3 low separately. Check hold API results and
log failures on a normal boot; LED failure must not block photos/radio.

### 4.6 Power lifecycle and button preservation

Keep normal cold boot and EXT1 photo/long-press behavior. Only PoC enables battery
wake scheduling. Retain a versioned/magic-checked model record in RTC memory;
reset evidence on cold/power-on reset or invalid retained record. Retain filter,
full-candidate elapsed/window limits and confirmed charging history in <=128 B.
Use explicit elapsed durations across timer sleeps: millis resets at deep-sleep
wake, so do not compare a saved pre-sleep millis value with the new boot clock.
A ten-second timer period contributes its elapsed interval only to consecutive
valid observations; invalid readings reset candidate time.

Shutdown retains GOING_TO_SLEEP/HTTP acknowledgements and bounded teardown:
stop USB MSC ownership, atomically close capture intake and drain the complete worker including preview/held
frame ownership (ordinary result publication still precedes preview), stop HTTP/mDNS/Wi-Fi/BLE with existing
notification flush, close logger before unmounting storage, release any current
frame, call camera shutdown/deinit, then assert CAM_PWDN high. Do not disable
BAT_EN. Unmount SD and leave capture task blocked with no pending work. For a
clean timer entry after a previously active session, enter deep sleep with a
short initial probe timer; subsequent probes schedule ten seconds. Always
re-arm both EXT1 and timer before sleeping; no branch may leave the button dead.
Failure to drain capture is a blocker to changing camera power: report it rather
than deinitializing an in-use driver. Shutdown API must be idempotent and track
whether camera was initialized, checking deinit errors; mock supplies a no-op.
Inspect the installed camera driver's SCCB ownership behavior before using Wire
after deinit, restoring the adapter bus if that version releases an external bus.

At the very first setup instructions, before RGB initialization, logger startup,
SD release/mount, camera init, USB MSC, tasks or BLE, inspect wake cause. For a
PoC timer wake, initialize only button return/input, Wire and battery monitor,
then probe. This branch must not increment operationalBootCount or read boot
configuration. If the shutter is already held, classify it immediately and let
the classified action take precedence over a simultaneous timer wake.

If charge is confirmed, enter a lightweight monitoring loop using battery samples
and RGB ticks only, with yielding delays no longer than 10 ms. Radios remain
off, camera deinitialized/powered down, storage unmounted and logger file/task
startup absent. A button is classified before normal setup resumes: return its
Short/Long intent to setup, initialize normal services once, then apply exactly
one photo for Short or the existing advertising-window behavior for Long. A
released short press must not be lost during that initialization. A hold must
not produce repeated photos; use the existing release/debounce rules. Before
switching to ordinary setup restore camera power and underlying bus state.

When charging stops, keep sampling until it either qualifies for full or resumes
charge; after a valid non-charging decision sleep with held white/full or off.
No camera/storage/radio startup is permitted in this transition. Full and ordinary
non-charging states use a ten-second timer probe; unknown also retries after ten
seconds with LED off. The initial probe can take one additional actual sample; sparse probes may
need tens of seconds or never yield charge evidence on a flat plateau. The fixed white consumes battery
current even unplugged, as explicitly accepted; do not claim USB detection or
minimum-chip-only sleep current. Measure total current for dark probing,
white-held sleep and charge-only blinking on the real board.

### 4.7 Resource, security and verification guardrails

Fixed rings/state/format buffers only; no sample-time String/history allocation,
new task, JSON heap document retained per sample or PSRAM use. Budget <=512 B
static normal RAM plus one recursive mutex, <=128 B RTC and <=128 B local
battery stack buffers; existing EventBus may create its existing temporary String
for the bounded token. Measure flash/RAM build delta; investigate >32 KiB flash
or >1 KiB static RAM growth instead of assuming it harmless. Camera frame
buffers must be freed in monitor-only sessions. No credential persistence,
logging secrets, new open network or changed authentication boundary.

Existing camera, storage and radio serial witnesses remain available. Battery-only
path service calls are verified through the host lifecycle harness; suggested
future physical diagnostic patterns are `battery: timer probe` and
`battery: monitor only` when hardware E2E cases are wired. Do not initialize a
logger task/file or write battery lines to SD during battery-only wake.
Keep the watchdog armed in normal operation. Battery I2C failures are bounded
and non-fatal. If the contract cannot be preserved, append `issue:` to the
feature negotiation.log and stop the affected work for orchestrator resolution.

Execute the real portable model with g++ from
`tests/test_battery_model_host.py`; execute actual RGB implementation with the
existing host GPIO/LEDC stub extended for overlay and hold tests. Add a host
lifecycle harness with injected hardware/service counters covering early wake,
shutdown and button intent. `tests/test_capture_gate_host.py` executes the real atomic gate and shutdown
orchestrator with preview ownership and controlled close-vs-claim races.
Assertions must observe output/service calls, not
only check source text. Add Unity suites `test_battery_model` and
`test_battery_monitor`, and extend parser, EventBus and HttpServer suites for
wire/JSON parity. Model coverage: raw endian/range/conversion, knots/clamp,
median transient rejection, charger debounce, C never F at high voltage, stable
F qualification, descending exit/hysteresis, invalid/recovery, retained elapsed,
clock wrap and unknown/unsupported wire lengths. Concurrency coverage: readers
only observe complete valid packed snapshots; callbacks perform zero I2C reads.

Run host tests, `./build.sh --platform poc`, `./build.sh --platform wokwi`,
`./test.sh lint`, `./test.sh unit`, `UNIT_ENV=poc ./test.sh unit`, then
`./test.sh all`. Note actual script unit mode compiles Unity for target; it does
not execute those suites without hardware. Host tests provide executed policy
coverage. Format changed C++ with clang-format and check --dry-run --Werror.
Run `./features.sh check`; orchestrator records test outcomes as tested: lines.

### 4.8 Physical signal ambiguity — bounded inference correction

Evidence supplied by the orchestrator: `/tmp/baby-battery-real-watch.jsonl`,
2026-12-13. The 23 explicitly USB-absent samples span 45.5 seconds and retain
`charging` while voltage moves 4065 → 4026 (after two seconds) → 4016 mV.
After USB returns, voltage steps 4016 → 4094 (two seconds) → 4103 mV and then
plateaus. These are persistent steps followed by plateaus, not continuous ramps.
USB-connected stationary samples also fluctuate around 4065..4084 mV.
The observations disprove HIGH => charging on this board. They do not identify
the exact analog cause: the official schematic feeds LED3/R43 from VBAT, so a
missing VBUS pull-up is not an established explanation. STAT gate voltage in
both power conditions would be needed to distinguish analog causes.

No existing VBUS measurement is shown: VBUS connects to the Type-C power pins,
charger VIN, power-path circuitry and protection; the exposed ADC divider senses
VBAT. Type-C CC pins have passive resistors, no readable PD controller. Neither
CH32's digital register/ADC protocol nor ETA6098 exposes a VBUS register. The
3V3 rail is regulated on both sources. USB Serial/JTAG enumeration/SOF/DTR or an
OS serial-device entry indicates a USB data host/session, not electrical VBUS:
a charger, power bank, charge-only cable or suspended host breaks that equivalence.
Espressif documents external GPIO/ADC sensing for self-powered S3 VBUS monitoring;
the internal PHY is not an unused built-in VBUS voltmeter. Do not toggle BAT_EN
to discover the source: that could simply power the board off.

Approved software-only policy (provisional thresholds, no USB guarantee):

1. Separate voltage validity from charge-signal validity. Valid ADC always keeps
   the filtered voltage and percent. Invalid ADC gives U with both missing values.
   A missing/ambiguous charge signal gives U with the numeric pair still present.
2. Debounced LOW remains evidence that STAT is not asserted. LOW plus high/stable
   voltage can qualify F with the existing estimated-full thresholds/hysteresis.
   HIGH at boot or on a plateau gives U; it does not start a white blink by itself.
3. Detect **persistent level steps**, not an endlessly required rising slope.
   Retain a prior approximately ten-second voltage median and recent median;
   examine changes within a thirty-second history. Initial candidate threshold:
   four raw ADC steps (about 39 mV at the nominal conversion), beyond the roughly
   two-step/20 mV fluctuations seen in this trace. Require the new level to remain
   across at least two subsequent five-second observation buckets (about ten
   seconds). A rise qualifies C = probable charge; a fall qualifies N = probable
   net discharge/no charge detected. These are estimates, not physical proof of
   charger current or VBUS. Known camera/radio/large-transfer load changes clear
   trend evidence and require a new stable baseline; a load rebound can mimic
   connection, and load growth can mimic disconnection.
4. Give C/N evidence a bounded ninety-second lifetime after its last qualified
   step. A flat HIGH signal does not renew that confidence. Opposite qualified
   evidence overrides it; otherwise expiry returns U while retaining current
   voltage/percent. Ninety seconds is an explicit confidence/power policy, not a
   physically validated charge interval. This necessarily allows white blinking
   to stop while a real connected charger remains on a flat/CV plateau. A new
   session already charging with no observable step can remain U indefinitely.
5. Keep F explicitly estimated. LOW plus high/stable voltage may establish it;
   prior F may retain its voltage hysteresis until a qualified new charging rise
   or voltage decline changes the estimate. HIGH alone must not replace F with C.
   Red critical errors retain priority; U/N restore ordinary status indication.
6. Persist the compact bucket/evidence record in checked RTC POD memory, with
   elapsed durations rather than boot-local millis values. Ten-second sleep
   probes provide sparse evidence; require actual distinct observations and do
   not fabricate ten samples from elapsed sleep. Unknown/N use deep sleep and
   periodic probes; C uses the existing lightweight blinking monitor until the
   confidence expires or evidence changes; F uses held white plus probes. Clear
   stale trend/confidence after reset or uncertain elapsed/load transitions.
   Detection may take tens of seconds or remain unknown; remove the universal
   fifteen-second detection promise. Compile-check the retained-record budget
   (<=128 B) and fixed normal-RAM budget before accepting the bucket layout.

The threshold and lifetime above are provisional observable-policy parameters,
not calibration evidence. They are sufficient to define hostile tests against
this trace, Wi-Fi noise, load changes, charging plateaus, startup already charging,
sparse sleep probes and unavailable readings as executable regression fixtures. No
software-only threshold can guarantee correct charge/USB classification here.

Implementation: previous reference is the average of two observed five-second
bucket medians (the median of an even pair); both candidate bucket medians must
exceed the same +/-39 mV reference. Buckets close only on a real observation;
there is no catch-up loop making synthetic sleep samples. A qualified step
re-anchors the reference, so unchanged voltage cannot refresh the ninety-second
confidence. Gaps over fifteen seconds clear observation history. The RTC record
is POD, compile-bounded to 128 B, and its layout version changed BAT1 to BAT2.

Known load boundaries queue an atomic invalidation; only tick mutates the RTC
model. Invalidation preserves only an already established full flag, clears the
old median/bucket/C/N evidence, and takes a fresh reading to revalidate full
hysteresis immediately; invalid ADC clears full normally. Overlapping sustained capture/preview, HTTP photo/preview/perftest/upload,
and Wi-Fi join/scan operations have a counted inhibition until the last owner
ends. Upload admission, owner identity and its load reservation are linearized
under one short portMUX critical section (atomics/state only), closed before
server stop and reopened on start. Cancel/finish/late disconnect releases exactly
once; an old owner cannot clear the new owner or file slot. A host test suspends
reservation while another thread closes admission. Photo/preview response
ownership uses the existing shared allocation and
RAII cleanup on normal completion, abort and early return. The capture counter
ends after preview frame release, before the drain gate reports idle. Radio
start/stop/connect/disconnect and actual modem power-save changes invalidate the
baseline; telemetry, SSE heartbeats and small status requests do not. Operational
startup invalidates, timer-only probes do not. After shutdown changes load, an
explicit tick consumes invalidation before deep-sleep reset, even inside the
normal one-second sampling interval. This may turn C into numeric U immediately
on entry to sleep: the prior load's evidence cannot certify the new context.

Contract impact: keep the current five state codes and four JSON fields, but U
allows either two valid values or two missing values; never a half-known pair.
X still requires two missing values and supported=false. C/N/F require numeric
pairs and supported=true. State wording/UI must make C/N inference explicit
(e.g. “Charge probable”, “Décharge probable”, “État de charge indéterminé”).
Existing strict clients reject numeric U, so contract, firmware and app must be
updated together. No USB boolean or new universal detection deadline is proposed.

Primary references for this correction:
- [Official Waveshare Rev1.1 schematic](https://files.waveshare.com/wiki/ESP32-S3-CAM-OVxxxx/ESP32-S3-CAM-OVxxxx_Rev1.1.pdf):
  BAT/EXIO/Type-C wiring, including VBAT-fed LED3/R43.
- [Espressif self-powered USB guidance](https://docs.espressif.com/projects/esp-iot-solution/en/latest/usb/usb_overview/usb_device_self_power.html):
  external VBUS sensing is needed; no native internal-PHY voltage detector.
- [Espressif USB device hardware connection](https://docs.espressif.com/projects/esp-usb/en/latest/esp32s3/usb_device.html):
  external divider/comparator monitoring for a self-powered S3.
- Context7 `/espressif/esp-idf`, queried for self-powered VBUS monitoring on
  2026-12-13; no new hardware action performed for this correction. A second
  Context7 check confirmed static portMUX initialization and task critical-section
  APIs for the short upload reservation transaction; no I/O runs inside it.

## 5. Commit Plan

1. `feat(esp32): add battery estimation model` — portable model, packed snapshot
   and wire formatter with executed host tests and compiling Unity suite.
2. `feat(esp32): sample PoC battery safely` — CH32 reader, shared SCCB/RTC guard,
   cached monitor and test coverage for failed reads and publication cadence.
3. `feat(esp32): expose battery on BLE and Wi-Fi` — GET_BATTERY, EventBus token,
   HTTP cached snapshot and transport parity unit tests.
4. `feat(esp32): show charging with white LED` — priority overlay, one-second
   blink, logical-white hold and host/Unity polarity and restoration tests.
5. `feat(esp32): monitor battery during sleep` — early timer branch, drained
   camera/storage shutdown, monitor-only loop, exact-once button continuation
   and lifecycle harness; include the reviewed atomic preview-drain fix and
   cooperative wait pump with executable regressions. Run the full firmware
   gates after this commit.

## 6. E2E Test Plan

### 01_system_ready/test_battery_capability.py

- User story: unsupported boards and cold starts keep normal boot behavior.
- Wokwi: boot default env, wait for setup, use available serial witnesses and
  confirm normal advertising/sleep/capture flow without battery hardware reads.
- Hardware: on PoC subscribe Status, GET_BATTERY, validate supported snapshot;
  repeat over provisioned Wi-Fi GET /battery and SSE after BLE is torn down.
- Assertions: `BATTERY:-1,-1,X` for unsupported; PoC enum/numeric invariants;
  STATUS remains transport-only; no spurious `PHOTO:` from battery observation.

### 02_nominal_capture/test_battery_during_capture.py

- User story: charging indication and telemetry coexist with captures/switches.
- Real PoC: connected battery charging, observe white 500/500 with timer/video;
  request battery, single shutter press, GET_CAM/SET_CAM, switch to Wi-Fi after
  existing handshake and capture again. Use serial capture completion plus
  PHOTO result and matching stored file as witnesses.
- Assertions: battery never delays a photo until HTTP completion during BLE;
  no SCCB/RTC errors, camera profile remains available, one photo per press;
  battery tokens match HTTP units/state and fit a default BLE payload.
- Wokwi cannot inject the CH32 hardware by default; exercise blink/policy through
  executed host harness and preserve normal unsupported Wokwi capture witnesses.

### 03_robustness_and_limits/test_battery_sleep_probe.py

- User story: charge can be detected from sleep without activating services.
- Real PoC: issue SLEEP; observe acknowledgement and radio teardown. Plug USB at
  an arbitrary phase; record whether a qualifying step gives probable-charge
  blinking, without a fixed deadline or a guaranteed result on a flat voltage.
  After LOW/high/stable voltage qualifies full, observe steady white, then
  unplug and observe eventual
  estimate revision with decreasing voltage. Press short and long in monitor
  mode, including immediately around a scheduled timer wake.
- Assertions: timer-only `battery: timer probe` / `battery: monitor only` have no
  Camera initialized, SD mounted, operational boot count increment, advertising,
  Wi-Fi startup or Photo captured witness; short creates exactly one capture,
  long opens BLE without capture; repeated held button does not loop photos;
  held full-white has no periodic dark flash and sleep disables radio access.
- Host fake service counters cover all branches deterministically, including
  retained timer evidence; Wokwi deep sleep is simulated and cannot prove RTC
  output retention or physical current.

### 03_robustness_and_limits/test_battery_invalid_measurement.py

- User story: invalid measurement never advertises empty/full or breaks capture.
- Use host fake I2C failure/short read/range overflow/charge-read failure and
  concurrent getter stress; optional compiled diagnostic fixture on bench,
  never an unrestricted production wire command for faking charge.
- Assertions: U/null/null and white overlay removed immediately; recovery
  restarts stable-full evidence; low-going unplug signature is evidence only;
  malformed firmware/client tokens cannot poison a valid snapshot. Capture and
  on-demand transport status remain available during invalid readings.

Run `./test.sh e2e simulate` and existing real capture/switch regressions where
available. Physical tests record board revision, measured battery/ADC voltage,
charger polarity and current in each power state. Do not report emulation as
proof of charger completion, charge current, ADC calibration or percent accuracy.

## Examples

These ignored vendor examples live under `esp32-s3/examples/` in the main
checkout; worktree provisioning does not copy them. They are references, not
runtime dependencies or authority for the Waveshare ADC conversion.

- `esp32-s3/examples/Esp32-CamWebsocket/`: camera and shared peripheral examples;
  useful for preserving JPEG/frame-buffer ownership while adding monitoring.
- `esp32-s3/examples/Freenove_Ultimate_Starter_Kit_for_ESP32_S3/C/Sketches/Sketch_11.2_SoftColorfulLight/Sketch_11.2_SoftColorfulLight.ino`:
  RGB PWM reference; retain this project's board mapping/channel separation.
- `esp32-s3/examples/ESP32-S3_work/deep_sleep_test.ino`: deep-sleep/button reference;
  this feature additionally needs timer-only wake discrimination and white hold.

## Sources

- [Official CH32 header](https://github.com/waveshareteam/Waveshare-ESP32-components/blob/master/sensor/custom_io_expander_ch32v003/include/custom_io_expander_ch32v003.h)
  and [implementation](https://github.com/waveshareteam/Waveshare-ESP32-components/blob/master/sensor/custom_io_expander_ch32v003/custom_io_expander_ch32v003.c):
  ADC range and byte protocol, consulted 2026-12-13.
- [Waveshare V1.1 schematic](https://files.waveshare.com/wiki/ESP32-S3-CAM-OVxxxx/ESP32-S3-CAM-OVxxxx_Rev1.1.pdf):
  divider, EXIO and charging inversion; physical board revision still to record.
- Context7 `/espressif/esp-idf`, requested 4.4.7, served nearest indexed v4.4:
  timer/EXT1 wake and RTC output requirements. Verify installed headers at build.
- Context7 `/espressif/esp32-camera`: deinitialization API and external SCCB port
  behavior; verify installed Arduino-bundled driver ownership before shutdown.

## Suggestions

- Provision ignored examples through worktree tooling as documented references.
- E2E owner: add hardware battery witnesses and explicitly separate them from
  default Wokwi unsupported capability checks; CH32 has no default sim model.
