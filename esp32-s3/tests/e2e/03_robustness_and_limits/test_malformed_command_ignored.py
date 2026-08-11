"""
E2E witness — malformed command is ignored, link stays up.

Validates that writing a non-PING payload to the Command characteristic
produces no PONG notification, does not drop the connection, and that a
subsequent valid PING still works (the device stayed in a clean state).

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    CHAR_STATUS,
    PAYLOAD_LINK_READY,
    PAYLOAD_PING,
    PAYLOAD_PONG,
    _bleak_available,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]


@pytest.mark.asyncio
async def test_malformed_command_ignored(real_ble_device, status_collector):
    """GARBAGE → no PONG; link stays up; subsequent PING still works."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected

        await client.start_notify(CHAR_STATUS, status_collector)

        # Drain the initial LINK_READY.
        first = await status_collector.wait_for_next(timeout=10.0)
        assert first == PAYLOAD_LINK_READY

        # Write a malformed payload.
        await client.write_gatt_char(CHAR_COMMAND, b"GARBAGE")

        # No PONG should arrive within the wait window.
        status_collector.reset()
        try:
            spurious = await status_collector.wait_for_next(timeout=3.0)
            # If something did arrive, it must not be PONG.
            assert spurious != PAYLOAD_PONG, (
                f"Device emitted PONG in response to GARBAGE — got '{spurious}'"
            )
        except (asyncio.TimeoutError, AssertionError):
            if "spurious" in dir() and spurious == PAYLOAD_PONG:
                raise

        # Link must still be up.
        assert client.is_connected, "Link dropped after malformed command"

        # A subsequent valid PING must still produce PONG.
        status_collector.reset()
        await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_PING)
        pong = await status_collector.wait_for_token((PAYLOAD_PONG,))
        assert pong == PAYLOAD_PONG, (
            f"Expected PONG after PING, got '{pong}' — device state not clean"
        )

        await client.stop_notify(CHAR_STATUS)
