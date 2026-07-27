"""
E2E regression guard — TRANSFER_COMPLETE teardown still works and does NOT
emit GOING_TO_SLEEP.

User story: the existing TRANSFER_COMPLETE teardown path still works and does
NOT emit GOING_TO_SLEEP — the app receives an abrupt disconnect for
TRANSFER_COMPLETE, distinct from the noticed sleep for SLEEP / idle-timeout.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    CHAR_STATUS,
    DEFAULT_NOTIFY_TIMEOUT,
    PAYLOAD_GOING_TO_SLEEP,
    PAYLOAD_LINK_READY,
    _bleak_available,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

_DISCONNECT_WAIT_S = 10.0


@pytest.mark.asyncio
async def test_sleep_does_not_break_transfer_complete(real_ble_device,
                                                      status_collector):
    """TRANSFER_COMPLETE → link drops in ≤10 s with NO GOING_TO_SLEEP notice."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        await client.start_notify(CHAR_STATUS, status_collector)
        try:
            # LINK_READY confirms the subscription landed.
            try:
                await asyncio.wait_for(
                    status_collector._event.wait(),  # noqa: SLF001
                    timeout=DEFAULT_NOTIFY_TIMEOUT,
                )
            except asyncio.TimeoutError:
                pytest.fail("No LINK_READY notification received")
            assert PAYLOAD_LINK_READY in status_collector.notifications[-1], (
                f"Expected LINK_READY, got "
                f"{status_collector.notifications[-1]!r}"
            )

            # TRANSFER_COMPLETE must keep its fast teardown (no GOING_TO_SLEEP).
            await client.write_gatt_char(
                CHAR_COMMAND, b"TRANSFER_COMPLETE", response=True
            )

            try:
                await asyncio.wait_for(
                    _wait_for_disconnect(client),
                    timeout=_DISCONNECT_WAIT_S,
                )
            except asyncio.TimeoutError:
                pytest.fail(
                    "Device did not disconnect within "
                    f"{_DISCONNECT_WAIT_S}s of TRANSFER_COMPLETE"
                )

            # Contract: TRANSFER_COMPLETE's teardown emits nothing on the
            # Status characteristic — only LINK_READY should be present.
            assert PAYLOAD_GOING_TO_SLEEP not in status_collector.notifications, (
                "TRANSFER_COMPLETE leaked a GOING_TO_SLEEP notification: "
                f"{status_collector.notifications!r}"
            )
            assert client.is_connected is False
        finally:
            try:
                await client.stop_notify(CHAR_STATUS)
            except Exception:
                pass  # already disconnected


async def _wait_for_disconnect(client) -> None:
    """Poll until the BleakClient reports disconnected.

    Mirrors the helper pattern in
    `03_robustness_and_limits/test_long_press_transfer_complete.py:84-87`.
    """
    while client.is_connected:
        await asyncio.sleep(0.25)