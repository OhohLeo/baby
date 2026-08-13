"""
E2E witness — LINK_READY notification then PING→PONG round-trip.

Validates the bidirectional BLE link: after connecting and subscribing to
the Status characteristic, the device emits `LINK_READY`; writing `PING`
to the Command characteristic produces a `PONG` Status notification.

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
async def test_ping_pong_round_trip(real_ble_device, status_collector):
    """Subscribe → LINK_READY → write PING → receive PONG."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected

        await client.start_notify(CHAR_STATUS, status_collector)

        # Wait for the initial LINK_READY notification.
        first = await status_collector.wait_for_next(timeout=10.0)
        assert first == PAYLOAD_LINK_READY, (
            f"Expected '{PAYLOAD_LINK_READY}', got '{first}'"
        )

        # Send the PING probe.
        await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_PING)

        # Wait for the PONG notification. The first command of a session also
        # triggers the Idle→BleActive promotion notify (`TRANSPORT:ble`,
        # exclusive-energy-modes) — per the Status contract, tokens other
        # than the awaited reply are ignored.
        pong = await status_collector.wait_for_token((PAYLOAD_PONG,))
        assert pong == PAYLOAD_PONG, f"Expected '{PAYLOAD_PONG}', got '{pong}'"

        await client.stop_notify(CHAR_STATUS)
