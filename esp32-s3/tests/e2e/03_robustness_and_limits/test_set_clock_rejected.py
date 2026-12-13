"""
E2E witness — an implausible time or offset is refused and the clock is left
as it was.

gatt-profile.yaml SET_CLOCK: a missing field, a non-numeric value or a value
out of range is REJECTED SILENTLY (no CLOCK: notify, clock unchanged).
openapi.yaml POST /clock: the same values answer 400 `Error`.

Requires a real ESP32-S3. Tagged `bleak`.
"""

import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from bleak_conftest import CHAR_COMMAND, CHAR_STATUS, PAYLOAD_LINK_READY, _bleak_available  # noqa: E402
from clock_http import (  # noqa: E402
    CLOCK_TOLERANCE_S,
    assert_clock_state,
    http,
    http_json,
    parse_clock_csv,
    set_clock_http,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

_NOW = int(time.time())
BAD_BLE = [
    b"SET_CLOCK:1600000000,60",       # before 2024
    b"SET_CLOCK:1704067199,0",        # MIN - 1
    b"SET_CLOCK:2145916800,0",        # MAX + 1
    f"SET_CLOCK:{_NOW},61".encode(),  # not a multiple of 15
    f"SET_CLOCK:{_NOW},855".encode(),
    f"SET_CLOCK:{_NOW},-735".encode(),
    f"SET_CLOCK:{_NOW}".encode(),     # missing offset
    b"SET_CLOCK:abc,0",
    f"SET_CLOCK:{_NOW},60,0".encode(),
    b"SET_CLOCK:",
]
BAD_HTTP = [
    "/clock?utc=1600000000&utc_offset=60",
    f"/clock?utc={_NOW}&utc_offset=61",
    f"/clock?utc={_NOW}",
    "/clock?utc_offset=60",
    "/clock",
    "/clock?utc=abc&utc_offset=0",
    "/clock?utc=2145916800&utc_offset=0",
    f"/clock?utc={_NOW}&utc_offset=+60",  # unencoded '+' decodes to a space
]


@pytest.mark.asyncio
async def test_ble_set_clock_rejected(real_ble_device, status_collector):
    if not _bleak_available():
        pytest.skip("bleak not installed")
    async with BleakClient(real_ble_device) as client:
        await client.start_notify(CHAR_STATUS, status_collector)
        await status_collector.wait_for_token((PAYLOAD_LINK_READY,), timeout=10.0)
        good = int(time.time())
        await client.write_gatt_char(CHAR_COMMAND, f"SET_CLOCK:{good},60".encode(), response=True)
        await status_collector.wait_for_token(("CLOCK:",), timeout=5.0)

        for payload in BAD_BLE:
            await client.write_gatt_char(CHAR_COMMAND, payload, response=True)
            echo = await status_collector.wait_for_token(("CLOCK:",), timeout=1.5, required=False)
            assert echo is None, f"{payload!r} must be rejected silently, got {echo}"

        await client.write_gatt_char(CHAR_COMMAND, b"GET_CLOCK", response=True)
        fields = parse_clock_csv(await status_collector.wait_for_token(("CLOCK:",), timeout=5.0))
        assert fields["set"] == "1" and int(fields["utc_offset"]) == 60, fields
        assert abs(int(fields["utc"]) - int(time.time())) <= CLOCK_TOLERANCE_S, fields
        await client.stop_notify(CHAR_STATUS)


def test_http_set_clock_rejected(device_http_ip):
    ip = device_http_ip
    status, _, _ = set_clock_http(ip, int(time.time()), -300)
    assert status == 200
    for path in BAD_HTTP:
        status, headers, body = http(ip, "POST", path)
        assert status == 400, f"POST {path} answered {status}"
        assert "application/json" in headers.get("Content-Type", ""), path
        assert b'"error"' in body, f"400 body is not an Error: {body!r}"
    status, _, state = http_json(ip, "GET", "/clock")
    assert status == 200
    assert_clock_state(state, utc_near=int(time.time()), utc_offset=-300)
