"""
E2E witness — manual SLEEP command emits GOING_TO_SLEEP and severs the link.

User story: the app writes `SLEEP` to the Command characteristic; the device
emits `GOING_TO_SLEEP` once and severs the link within the flush window.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    CHAR_STATUS,
    PAYLOAD_GOING_TO_SLEEP,
    PAYLOAD_LINK_READY,
    PAYLOAD_PING,
    PAYLOAD_PONG,
    PAYLOAD_SLEEP,
    _bleak_available,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

_NOTICE_TIMEOUT_S = 10.0
_DISCONNECT_AFTER_NOTICE_WAIT_S = 5.0
_CRASH_MARKERS = ("Guru Meditation Error", "panic", "abort", "Backtrace:")


@pytest.mark.asyncio
async def test_manual_sleep_command(real_ble_device, status_collector):
    """Subscribe → LINK_READY → PING/PONG sanity → write SLEEP → GOING_TO_SLEEP
    → link drops."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected

        await client.start_notify(CHAR_STATUS, status_collector)
        try:
            first = await status_collector.wait_for_next(timeout=10.0)
            assert first == PAYLOAD_LINK_READY, (
                f"Expected '{PAYLOAD_LINK_READY}', got '{first}'"
            )

            # Optional link sanity ping before the destructive command.
            await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_PING)
            pong = await status_collector.wait_for_token((PAYLOAD_PONG,))
            assert pong == PAYLOAD_PONG, (
                f"Expected '{PAYLOAD_PONG}' after PING, got '{pong}'"
            )

            # Manual sleep request.
            await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_SLEEP,
                                         response=True)

            # GOING_TO_SLEEP must arrive within the notice window.
            notice = await asyncio.wait_for(
                status_collector.wait_for_token((PAYLOAD_GOING_TO_SLEEP,), timeout=_NOTICE_TIMEOUT_S),
                timeout=_NOTICE_TIMEOUT_S,
            )
            assert notice == PAYLOAD_GOING_TO_SLEEP, (
                f"Expected '{PAYLOAD_GOING_TO_SLEEP}' after SLEEP, got '{notice}'"
            )

            observed = " | ".join(status_collector.notifications)
            for marker in _CRASH_MARKERS:
                assert marker not in observed, (
                    f"Crash marker '{marker}' leaked into Status stream"
                )

            try:
                await asyncio.wait_for(
                    _wait_for_disconnect(client),
                    timeout=_DISCONNECT_AFTER_NOTICE_WAIT_S,
                )
            except asyncio.TimeoutError:
                pytest.fail(
                    "Device did not disconnect within "
                    f"{_DISCONNECT_AFTER_NOTICE_WAIT_S}s of GOING_TO_SLEEP"
                )
            assert client.is_connected is False
        finally:
            try:
                await client.stop_notify(CHAR_STATUS)
            except Exception:
                pass  # already disconnected


async def _wait_for_disconnect(client) -> None:
    """Poll until the BleakClient reports disconnected."""
    while client.is_connected:
        await asyncio.sleep(0.25)