"""
E2E witness — a steady PING heartbeat keeps the device awake past the 120 s
inactivity window.

User story: a steady PING cadence (30 s) keeps the device awake; the device
must NOT deep-sleep while the app is actively heartbeating, even when the
inactivity window (120 s) elapses since session start.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`. ~150 s wall-clock.
"""

import asyncio
import time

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

_HEARTBEAT_INTERVAL_S = 30.0
_TOTAL_RUN_S = 150.0  # well past the 120 s inactivity window.


@pytest.mark.asyncio
async def test_ping_resets_inactivity(real_ble_device, status_collector):
    """Sustained PING heartbeat → device stays awake past the idle window."""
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

            # Drain LINK_READY then run the heartbeat loop. Each PING must be
            # acked by a PONG; the link must stay up across the inactivity
            # window that the timer is being repeatedly reset past.
            status_collector.reset()
            start = time.monotonic()
            while time.monotonic() - start < _TOTAL_RUN_S:
                await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_PING)
                pong = await status_collector.wait_for_token((PAYLOAD_PONG,), timeout=10.0)
                assert pong == PAYLOAD_PONG, (
                    f"Expected '{PAYLOAD_PONG}' after PING, got '{pong}'"
                )
                # Heartbeat cadence per feature.md §2 (target 30 s).
                await asyncio.sleep(_HEARTBEAT_INTERVAL_S)

            # After 150 s of heartbeating the link must still be up.
            assert client.is_connected, (
                "Link dropped while the heartbeat was active — device slept "
                "despite a steady PING cadence"
            )

            # No GOING_TO_SLEEP must have arrived during the heartbeating.
            assert PAYLOAD_GOING_TO_SLEEP not in status_collector.notifications, (
                f"GOING_TO_SLEEP emitted during active heartbeating: "
                f"{status_collector.notifications!r}"
            )

            # Cleanly end the session if the device is still up.
            try:
                await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_SLEEP,
                                             response=True)
            except Exception:
                pass  # best-effort teardown; link may have already torn
        finally:
            try:
                await client.stop_notify(CHAR_STATUS)
            except Exception:
                pass