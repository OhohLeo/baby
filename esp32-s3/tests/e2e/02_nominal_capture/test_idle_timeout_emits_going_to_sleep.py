"""
E2E witness — idle timeout emits GOING_TO_SLEEP then severs the BLE link.

User story: while the app is connected and subscribed but no longer
heartbeating, the device waits the 120 s inactivity window, then emits
GOING_TO_SLEEP on the Status characteristic and severs the BLE link.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.

Note: ~130 s wall-clock per run (120 s inactivity window + ~10 s slack);
acceptable for a real-hardware-only witness.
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
    _bleak_available,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

# Inactivity window per feature.md §2 (120 s) plus slack for the flush + link
# drop. Anything below this and the device would be sleeping prematurely.
_IDLE_TIMEOUT_WAIT_S = 130.0
_DISCONNECT_AFTER_NOTICE_WAIT_S = 5.0
_CRASH_MARKERS = ("Guru Meditation Error", "panic", "abort", "Backtrace:")


@pytest.mark.asyncio
async def test_idle_timeout_emits_going_to_sleep(real_ble_device, status_collector):
    """Subscribe → LINK_READY → PING/PONG → silence → GOING_TO_SLEEP → drop."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected

        await client.start_notify(CHAR_STATUS, status_collector)
        try:
            # LINK_READY confirms the subscription landed.
            first = await status_collector.wait_for_next(timeout=10.0)
            assert first == PAYLOAD_LINK_READY, (
                f"Expected '{PAYLOAD_LINK_READY}', got '{first}'"
            )

            # Send one PING to confirm the link + reset the inactivity timer
            # to a known point before the silence.
            await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_PING)
            pong = await status_collector.wait_for_token((PAYLOAD_PONG,))
            assert pong == PAYLOAD_PONG, (
                f"Expected '{PAYLOAD_PONG}' after PING, got '{pong}'"
            )

            # Silence: stop writing anything and wait for GOING_TO_SLEEP.
            # (No outer asyncio.wait_for: an identical outer deadline used to
            # cancel the inner wait at the same instant it would fail, turning
            # the meaningful timeout message into a bare CancelledError.)
            notice = await status_collector.wait_for_token(
                (PAYLOAD_GOING_TO_SLEEP,), timeout=_IDLE_TIMEOUT_WAIT_S
            )
            assert notice == PAYLOAD_GOING_TO_SLEEP, (
                f"Expected '{PAYLOAD_GOING_TO_SLEEP}' after idle window, "
                f"got '{notice}'"
            )

            # No crash marker leaked through the Status notifications.
            observed = " | ".join(status_collector.notifications)
            for marker in _CRASH_MARKERS:
                assert marker not in observed, (
                    f"Crash marker '{marker}' leaked into Status stream"
                )

            # Link must drop shortly after the notice (radio teardown).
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