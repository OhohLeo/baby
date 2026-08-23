# Bench scripts — camera warm-up verification

Ad-hoc harness used to verify the camera warm-up on real hardware. Not part of
`./test.sh`: these talk to a physically connected board and are meant to be run
by hand at the bench.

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
