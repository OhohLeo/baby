"""
E2E witness — GOING_TO_SLEEP is emitted exactly once per sleep transition.

User story: GOING_TO_SLEEP is emitted exactly once per sleep transition; no
duplicate notice and no spurious notice after the link tears.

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
    PAYLOAD_SLEEP,
    _bleak_available,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

_POST_SLEEP_COLLECT_S = 10.0
_DISCONNECT_AFTER_NOTICE_WAIT_S = 5.0


@pytest.mark.asyncio
async def test_going_to_sleep_only_once(real_ble_device, status_collector):
    """SLEEP → exactly one GOING_TO_SLEEP notification → link drops."""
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

            await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_SLEEP,
                                         response=True)

            # Collect all notifications for the post-SLEEP window (or until
            # the link drops, whichever is first).
            try:
                await asyncio.wait_for(
                    _wait_for_disconnect(client),
                    timeout=_POST_SLEEP_COLLECT_S,
                )
            except asyncio.TimeoutError:
                pytest.fail(
                    "Device did not disconnect within "
                    f"{_POST_SLEEP_COLLECT_S}s of SLEEP — no sleep transition"
                )

            notices = status_collector.notifications
            count = notices.count(PAYLOAD_GOING_TO_SLEEP)
            assert count == 1, (
                f"Expected exactly one GOING_TO_SLEEP, got {count}: {notices!r}"
            )

            assert client.is_connected is False, (
                "Link stayed up after sleep notice — teardown did not run"
            )
        finally:
            try:
                await client.stop_notify(CHAR_STATUS)
            except Exception:
                pass  # already disconnected


async def _wait_for_disconnect(client) -> None:
    """Poll until the BleakClient reports disconnected."""
    while client.is_connected:
        await asyncio.sleep(0.25)