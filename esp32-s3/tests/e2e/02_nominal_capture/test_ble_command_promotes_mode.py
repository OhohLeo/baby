"""
E2E witness — any non-PING BLE command during the long-press advertising
window promotes the device to full connectivity idle timeout for the
remainder of the session.

User Story: while the device is in the 2-minute long-press advertising
window, the app connects and sends a STATUS command (a non-PING
app-level command). The device must promote to the 5-min idle path (which
in turn keeps Wi-Fi/BLE/HTTP up long enough for provisioning to finish).

STATUS replaced START_AP here when the device-hosted AP was removed. It is a
strictly better probe: non-mutating, so the test proves the promotion hook
without also driving a radio bring-up it never cared about.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.

Manual runbook:
  1. Flash the realhw firmware: `./build.sh --deploy`
  2. Let the device enter deep sleep.
  3. Press and HOLD the BOOT button >= 2 seconds, then release.
  4. Within the 2-minute advertising window, run this witness.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    CHAR_STATUS,
    DEFAULT_NOTIFY_TIMEOUT,
    DEVICE_NAME,
    DEFAULT_SCAN_TIMEOUT,
    PAYLOAD_LINK_READY,
    StatusNotificationCollector,
    _bleak_available,
    await_token,
)

try:
    from bleak import BleakClient, BleakScanner
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]
    BleakScanner = None  # type: ignore[assignment]


@pytest.mark.asyncio
async def test_ble_command_promotes_mode(real_ble_device, status_collector):
    """A STATUS command during the long-press window must promote."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        # Subscribe to Status notifications to observe LINK_READY (proves we
        # connected inside the window).
        await client.start_notify(CHAR_STATUS, status_collector)

        try:
            # Wait for LINK_READY so we know the link is up.
            try:
                first = await asyncio.wait_for(
                    status_collector._event.wait(),
                    timeout=DEFAULT_NOTIFY_TIMEOUT,
                )
            except asyncio.TimeoutError:
                pytest.fail("No LINK_READY notification received")
            assert first, "LINK_READY missing"
            link_ready_payload = status_collector.notifications[-1]
            assert PAYLOAD_LINK_READY in link_ready_payload, (
                f"Expected LINK_READY, got {link_ready_payload!r}"
            )

            # Send a STATUS command — a non-PING app-level command that
            # must promote the device from LongPressWindow to PhotoWake.
            status_collector.reset()
            await client.write_gatt_char(CHAR_COMMAND, b"STATUS", response=True)

            # Wait for the TRANSPORT:<kind> reply — proof the command was
            # dispatched through handleBleCommand(), which is the promotion
            # hook. Token-specific wait rather than notifications[-1]: the
            # first command of a session ALSO fires the Idle->BleActive
            # promotion notify, and both are TRANSPORT: tokens here, so any
            # TRANSPORT: arrival is sufficient evidence of dispatch.
            response = await await_token(
                status_collector,
                ("TRANSPORT:",),
                DEFAULT_NOTIFY_TIMEOUT * 2,
            )
            assert response is not None, (
                "No TRANSPORT: response to STATUS "
                f"within window; saw {status_collector.notifications!r}"
            )
        finally:
            await client.stop_notify(CHAR_STATUS)