# Bench scripts — hardware verification by hand

Ad-hoc harness used to verify behaviour on real hardware (camera warm-up,
Wi-Fi throughput). Not part of `./test.sh`: these talk to a physically
connected board and are meant to be run by hand at the bench.

The `tests/e2e/` suites remain the automated ones. This directory exists because
the warm-up path **cannot** be exercised in Wokwi — the sim compiles
`CameraMock`, which has no sensor and therefore no 3A loops to converge (see
`tests/e2e/01_system_ready/test_camera_warmup_absent_in_sim.py`, which guards
exactly that).

## Scripts

| script | what it does |
|---|---|
| `boot_log.py [port] [seconds]` | Resets the board and dumps its boot serial log. |
| `timings.py <log>` | Pulls the lifecycle markers out of a captured log, with deltas. |
| `ble_capture.py <out.log>` | Resets, connects over BLE, fires `CAPTURE`, saves the serial log. |
| `ble_settings.py <out.log>` | `GET_CAM` / `SET_CAM:` round trip, including that a REJECTED write is silent and changes nothing. |
| `ble_settings_persist.py` | Writes a non-default value, hard-resets, and checks it survived. |
| `wifi_throughput.py [ip]` | Ping + `GET /perftest` + optional `GET /photos/<id>` throughput measurement over Wi-Fi. |

`ble_capture.py` needs `bleak`; use a **release-build** CPython, not a debug
build — `tests/e2e/` documents why (dbus_fast dies randomly under bleak's BLE
churn on a debug interpreter).

```bash
python3 -m venv /tmp/bench-venv && /tmp/bench-venv/bin/pip install bleak pyserial
/tmp/bench-venv/bin/python tests/bench/ble_capture.py /tmp/cap.log
python3 tests/bench/timings.py /tmp/cap.log
```

`ble_capture.py` has a hard-coded `ADDR`; read yours off a scan or from the
`baby` advertisement.

## Two traps, both hit the hard way

**Never open the serial port while an upload is running.** Opening it pulses
DTR/RTS, which resets the chip — mid-upload that aborts the write and leaves a
half-programmed flash. `ble_capture.py` refuses to start if anything else holds
the port (`fuser`). Recovery, if it happens anyway: just reflash, the ROM
bootloader always answers.

**Gate on the upload PROCESS EXITING, not on a string in its log.** Waiting for
`Hash of data verified` matched the wrong line once and started the capture
early, which is how the above happened.

## Observing the warm-up

The drain only runs while the budget is live (`cfg::CAMERA_WARMUP_BUDGET_MS`,
800 ms from `camera::init()`). A BLE-driven capture arrives seconds after boot,
long past the deadline, so it logs nothing. To see it, inflate the budget:

```bash
PLATFORMIO_BUILD_FLAGS="-DCAMERA_WARMUP_BUDGET_MS_OVERRIDE=15000" \
  pio run -e realhw_ov3660 --target upload --upload-port /dev/ttyACM0
```

Reference result on a real OV3660, 2026-08-23:

```
[CAM] warmup armed (15000 ms budget)          t=838
[CAM] warmup converged after 3 frames in 165 ms (light=1455104)
```

`light` is `exposure * gain` read back from the sensor's own metering. Non-zero
and non-saturated means the registers decoded correctly; the early exit means
the convergence detector fired rather than spending the budget.

**Reflash without the override afterwards** — that build is not shippable.

## Wi-Fi throughput

`wifi_throughput.py` drives, from the computer, the bench methodology written
down in `lib/BootConfig/BootConfig.h`: ping isolates latency (hundreds of ms =
power save or RF trouble), `GET /perftest?bytes=N` measures the radio/TCP path
alone (RAM-sourced, no SD), and `GET /photos/<id>` adds the SD_MMC 1-bit read
path — the delta between the last two is the SD cost. Stdlib only, no venv.

```bash
python3 tests/bench/wifi_throughput.py 192.168.1.169 --runs 5 --photo 42
```

The IP falls back to `DEVICE_IP` (environment, then repo-root `.env`). For a
clean session: build with `NO_SLEEP=1` so the idle timers cannot put the board
to sleep mid-bench, and prefer the `/config.json` diagnostic boot (see
`config.example.json` and `lib/BootConfig/BootConfig.h`) so the BLE stack never
starts — although the normal path is also coex-free once Wi-Fi is up, since the
firmware fully deinits BLE then. Cross-check the script's numbers against the
firmware's own `perftest: ... kbit/s (RSSI ...)` serial log line.

Keep `--runs` at 3 or more: the first transfer after an idle period is
reliably ~3x slower than the following ones (observed 0.70 vs 2.2–3.2 Mbit/s
at 64 KiB — the link re-asserts PM=0 and re-selects rates on wake), so a
single-run number measures the wake-up, not the link.

### Optimisation catalogue (state as of 2026-09-05)

**Already in place — do not re-propose:**
`WIFI_PS_NONE` asserted and re-asserted around every transfer
(`lib/WifiManager/WifiManager.cpp` `disablePowerSave` / `reassertLinkPowerState`,
hooked per bulk GET via `assertPhotoTransferPower`); `setNoDelay(true)` on all
bulk paths; 16 KiB TX chunks; BLE fully deinited while Wi-Fi is the transport
(coex starves TCP otherwise — hardware-observed).

**Firmware knobs never configured — low-risk candidates, in rough
impact/effort order:**

| knob | expected effect | risk |
|---|---|---|
| `WiFi.setTxPower(WIFI_POWER_19_5dBm)` / `esp_wifi_set_max_tx_power` | read the effective value first; a low default costs RSSI and rate selection | low |
| `esp_wifi_set_protocol(11B\|G\|N)` | guarantee 802.11n is negotiated (long-range/legacy fallback halves rates) | low |
| `esp_wifi_set_inactive_time` | keeps the AP from dozing the STA between transfers | low |
| `esp_wifi_set_bandwidth(HT40)` | can double PHY rate on a quiet channel; often *worse* in congested 2.4 GHz | medium |
| Static IP | shaves DHCP off connect time only; no throughput effect | low |

**The structural ceiling:** lwIP's baked-in `SND_BUF` ≈ 5.7 KB in the prebuilt
arduino-esp32 libs (`lib/HttpServer/HttpServer.cpp` top-of-file comment) caps a
single TCP stream at roughly `5.7 KB / RTT` — ~0.9 Mbit/s at 50 ms RTT, which
matches the observed 0.7–1.1 Mbit/s. Not overridable from `build_flags`; the
real fixes are a pioarduino/ESP-IDF build with `CONFIG_LWIP_TCP_SND_BUF_DEFAULT`
and `CONFIG_LWIP_TCP_WND_DEFAULT` raised, or an async HTTP server. Both are
heavy changes — decide only after the script shows the ceiling is what binds.

**Environment (no firmware change):** AP channel (2.4 GHz congestion — scan the
neighbourhood), AP beacon/DTIM interval, RSSI/distance, interferers (microwave,
Bluetooth, USB 3 cables near the antenna).

## Reference results

`wifi_throughput.py` — STA on a household AP, RSSI −68…−73 dBm, 2026-09-05:

```
ping                   avg 10–15 ms, 0% loss (max spikes ~100 ms)
perftest 64 KiB        median 2.4 Mbit/s
perftest 256 KiB       median 3.1 Mbit/s
perftest 1024 KiB      median 2.7 Mbit/s
photos/<id> (97 KB)    median 1.3 Mbit/s  — 42% of the raw rate; SD_MMC 1-bit cost
```

The historical 0.7–1.1 Mbit/s (fast-photo-preview spec) did not reproduce on an
idle link — the raw radio/TCP path sustains ~3 Mbit/s.

**Root cause of the erratic throughput, found 2026-09-05 by inter-burst gap
analysis (timestamping each recv on the client): the CLIENT's Wi-Fi power
save, not the SD and not the device.** The device fills its ~5.7 KB lwIP send
buffer, then stalls exactly 102.4 ms — one beacon interval — because the AP
buffers frames toward the dozing client until the next beacon. Signature:
recv bursts of ~5760 B separated by 102.4 ms gaps, identical on `/perftest`
(RAM) and `/photos` (SD). With the client's power save off
(`nmcli con modify <ssid> 802-11-wireless.powersave 2` on Linux), the same
transfers ran 3–5x faster and the gaps vanished. Decomposition on the clean
link, photo 97 KB:

```
network only (perftest, same bytes)   349 ms
full photo                            415 ms   (+65 ms)
  FAT lookup + open (304 - preview)    ~32 ms per request
  pure SD read                         ~34 ms  =>  ~2.7 MiB/s — healthy
upload write path (POST /upload)      150–310 KB/s (WebServer byte-wise
                                      multipart parse + ~5.7 KB RX window,
                                      not the SD: a capture's single
                                      saveFile write is ~100 KB in <0.7 s)
```

Consequence for the app: phones keep Wi-Fi power save ON and it cannot be
disabled from an app, so the phone-side transfer sees the same beacon-paced
stalls. The firmware lever that would make transfers robust to a dozing
client is a bigger TCP send buffer (more data in flight per beacon wake:
5.7 KB/102 ms ≈ 0.45 Mbit/s floor today, 64 KB would lift it ~10x) — i.e. the
`SND_BUF` ceiling below, which is a build-system change, not a code knob.

Real OV3660 on `/dev/ttyACM0`, 2026-08-23.

`ble_settings.py` — all seven cases pass:

```
GET_CAM -> CAM:light_frequency=hz50,exposure_bias=0,low_light=auto,
           orientation=normal,sensor=OV3660,resolution=2048x1536,jpeg_quality=10
SET_CAM:light_frequency=hz60   -> echo carries hz60
SET_CAM:light_frequency=hz99   -> silent, as contracted
SET_CAM:shutter=fast           -> silent, as contracted
SET_CAM:exposure_bias=9        -> silent, as contracted
GET_CAM -> hz60 kept, exposure_bias still 0
```

The three silent cases are the ones worth re-running after any change to the
parser: the contract says a rejected write emits nothing AND changes nothing,
and an implementation that coerced a bad token to a default would still pass a
naive round-trip test.

`ble_settings_persist.py` — `exposure_bias=-2` and `orientation=mirror` both
survive an EN-pulse reset, which is what proves the values reach NVS rather than
just living in RAM for the session.
