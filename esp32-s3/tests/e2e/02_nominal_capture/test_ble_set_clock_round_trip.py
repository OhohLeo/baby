"""
E2E witness — the phone sets the time over Bluetooth and can read it back.

gatt-profile.yaml: `SET_CLOCK:<utc>,<utc_offset>` answers with exactly one
`CLOCK:<csv>` echo of the state now in force; `GET_CLOCK` answers the same.
The echo is never awaited by the app (fire-and-forget), but the device MUST
send it, and the values must be what was set.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from bleak_conftest import CHAR_COMMAND, CHAR_STATUS, PAYLOAD_LINK_READY, _bleak_available  # noqa: E402
from clock_http import CLOCK_TOLERANCE_S, parse_clock_csv  # noqa: E402

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]


def _assert_clock(token: str, utc_near: int, utc_offset: int) -> None:
    fields = parse_clock_csv(token)
    assert fields.get("set") == "1", f"clock not set: {token}"
    assert abs(int(fields["utc"]) - utc_near) <= CLOCK_TOLERANCE_S, token
    assert int(fields["utc_offset"]) == utc_offset, token


@pytest.mark.asyncio
async def test_ble_set_clock_round_trip(real_ble_device, status_collector):
    """SET_CLOCK:<now>,60 -> CLOCK:set=1,…; GET_CLOCK -> the same state."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        await client.start_notify(CHAR_STATUS, status_collector)
        await status_collector.wait_for_token((PAYLOAD_LINK_READY,), timeout=10.0)

        now = int(time.time())
        await client.write_gatt_char(CHAR_COMMAND, f"SET_CLOCK:{now},60".encode(), response=True)
        echo = await status_collector.wait_for_token(("CLOCK:",), timeout=5.0)
        _assert_clock(echo, now, 60)

        # A leading '+' is not required and MUST be accepted.
        now = int(time.time())
        await client.write_gatt_char(CHAR_COMMAND, f"SET_CLOCK:{now},+330".encode(),
                                     response=True)
        _assert_clock(await status_collector.wait_for_token(("CLOCK:",), timeout=5.0), now, 330)

        await client.write_gatt_char(CHAR_COMMAND, b"GET_CLOCK", response=True)
        read = await status_collector.wait_for_token(("CLOCK:",), timeout=5.0)
        _assert_clock(read, int(time.time()), 330)

        await client.stop_notify(CHAR_STATUS)
