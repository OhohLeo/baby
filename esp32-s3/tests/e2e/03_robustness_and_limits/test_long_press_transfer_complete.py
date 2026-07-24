"""
E2E witness — TRANSFER_COMPLETE during the long-press advertising window
triggers the existing teardown path and the device returns to deep sleep.

User Story: while the device is in the 2-minute long-press advertising
window, the app transfers photos to the phone and sends TRANSFER_COMPLETE.
The device must deinit Wi-Fi and BLE, re-arm the button wake source, and
enter deep sleep (the same teardown path used in normal connectivity mode).

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.

Manual runbook:
  1. Flash the realhw firmware: `./build.sh --deploy`
  2. Let the device enter deep sleep.
  3. Press and HOLD the BOOT button >= 2 seconds, then release.
  4. Within the 2-min advertising window, run this witness.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    CHAR_STATUS,
    DEFAULT_NOTIFY_TIMEOUT,
    PAYLOAD_LINK_READY,
    StatusNotificationCollector,
    _bleak_available,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]


@pytest.mark.asyncio
async def test_long_press_transfer_complete(real_ble_device, status_collector):
    """TRANSFER_COMPLETE during the long-press window runs the teardown."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        await client.start_notify(CHAR_STATUS, status_collector)
        try:
            # Wait for LINK_READY to confirm the link is up.
            try:
                await asyncio.wait_for(
                    status_collector._event.wait(),
                    timeout=DEFAULT_NOTIFY_TIMEOUT,
                )
            except asyncio.TimeoutError:
                pytest.fail("No LINK_READY notification received")
            assert PAYLOAD_LINK_READY in status_collector.notifications[-1], (
                f"Expected LINK_READY, got {status_collector.notifications[-1]!r}"
            )

            # Send TRANSFER_COMPLETE. The existing teardown path runs
            # (stop adv, BLE deinit, re-arm EXT1, deep sleep). The BLE link
            # must drop as the device disconnects.
            await client.write_gatt_char(
                CHAR_COMMAND, b"TRANSFER_COMPLETE", response=True
            )

            # Give the device up to 10 seconds to disconnect (BLE deinit
            # happens in loop() after the deferred shutdown flag is set).
            try:
                await asyncio.wait_for(
                    _wait_for_disconnect(client),
                    timeout=10.0,
                )
            except asyncio.TimeoutError:
                pytest.fail("Device did not disconnect after TRANSFER_COMPLETE")
        finally:
            try:
                await client.stop_notify(CHAR_STATUS)
            except Exception:
                pass  # already disconnected


async def _wait_for_disconnect(client) -> None:
    """Poll until the BleakClient reports disconnected."""
    while client.is_connected:
        await asyncio.sleep(0.25)