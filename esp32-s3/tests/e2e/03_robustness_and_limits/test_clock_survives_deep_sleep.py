"""
E2E witness — the time survives deep sleep on every board.

The clock lives in the libc system time, kept on the RTC timer through deep
sleep, with its known-flag and offset in RTC memory (esp32_spec.md §1.1). A
device that slept and woke must still answer GET_CLOCK with set=1 and a time
within the drift budget — without the app setting it again.

The drift budget is bench configuration (CLOCK_SLEEP_DRIFT_S, default 5 s)
until it has been measured; record the measurement as a `tested:` line.

Requires a real ESP32-S3 and an operator: a deep-sleeping board cannot read
the serial bench token, and a DTR/RTS reset is a chip reset rather than a
deep-sleep wake, so the wake MUST be a shutter press. Set CLOCK_SLEEP_MANUAL=1
to run it, with `pytest -s` (it prompts). Tagged `bleak`.
"""

import asyncio
import os
import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from bleak_conftest import (  # noqa: E402
    CHAR_COMMAND,
    CHAR_STATUS,
    PAYLOAD_GOING_TO_SLEEP,
    PAYLOAD_LINK_READY,
    PAYLOAD_SLEEP,
    _bleak_available,
    _scan_for_device,
)
from clock_http import parse_clock_csv  # noqa: E402

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

DRIFT_S = int(os.environ.get("CLOCK_SLEEP_DRIFT_S", "5"))


@pytest.mark.skipif(os.environ.get("CLOCK_SLEEP_MANUAL") != "1",
                    reason="manual deep-sleep witness (set CLOCK_SLEEP_MANUAL=1)")
@pytest.mark.asyncio
async def test_clock_survives_deep_sleep(real_ble_device, status_collector):
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        await client.start_notify(CHAR_STATUS, status_collector)
        await status_collector.wait_for_token((PAYLOAD_LINK_READY,), timeout=10.0)
        await client.write_gatt_char(CHAR_COMMAND, f"SET_CLOCK:{int(time.time())},60".encode(),
                                     response=True)
        await status_collector.wait_for_token(("CLOCK:",), timeout=5.0)
        await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_SLEEP, response=True)
        await status_collector.wait_for_token((PAYLOAD_GOING_TO_SLEEP,), timeout=10.0)

    await asyncio.sleep(10.0)  # actually asleep for a while
    input("Press the shutter once to wake the board from deep sleep, then press Enter... ")
    device = _scan_for_device()
    if device is None:
        pytest.skip("Device did not come back after the bench wake")

    status_collector.reset()
    async with BleakClient(device) as client:
        await client.start_notify(CHAR_STATUS, status_collector)
        await status_collector.wait_for_token((PAYLOAD_LINK_READY,), timeout=10.0)
        # Deliberately NO SET_CLOCK: the time must have survived on its own.
        await client.write_gatt_char(CHAR_COMMAND, b"GET_CLOCK", response=True)
        fields = parse_clock_csv(await status_collector.wait_for_token(("CLOCK:",), timeout=5.0))
        assert fields["set"] == "1", f"clock lost across deep sleep: {fields}"
        assert int(fields["utc_offset"]) == 60, fields
        drift = int(fields["utc"]) - int(time.time())
        assert abs(drift) <= DRIFT_S, f"clock drifted {drift}s across deep sleep (budget {DRIFT_S}s)"
        await client.stop_notify(CHAR_STATUS)
