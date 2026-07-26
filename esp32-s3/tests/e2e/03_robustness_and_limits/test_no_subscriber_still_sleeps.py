"""
E2E witness — device still sleeps on SLEEP with no Status subscriber.

User story: even with no central subscribed to the Status characteristic,
the device still sleeps on a `SLEEP` command — the GOING_TO_SLEEP notify is
silently dropped by NimBLE, but the teardown + deep sleep proceeds; the only
externally observable effect is the BLE link dropping.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    PAYLOAD_SLEEP,
    _bleak_available,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

_TEARDOWN_WAIT_S = 10.0


@pytest.mark.asyncio
async def test_no_subscriber_still_sleeps(real_ble_device):
    """Connect without subscribing → write SLEEP → link drops within 10 s."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected

        # Deliberately DO NOT call start_notify — no Status subscriber.
        # NimBLE silently drops the GOING_TO_SLEEP PDU but the teardown +
        # esp_deep_sleep_start() must still proceed (feature.md §2 +
        # esp32_spec.md §4.7).
        await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_SLEEP,
                                     response=True)

        try:
            await asyncio.wait_for(
                _wait_for_disconnect(client),
                timeout=_TEARDOWN_WAIT_S,
            )
        except asyncio.TimeoutError:
            pytest.fail(
                "Device did not disconnect within "
                f"{_TEARDOWN_WAIT_S}s of SLEEP without a Status subscriber "
                "— no-subscriber sleep path broken"
            )

        assert client.is_connected is False


async def _wait_for_disconnect(client) -> None:
    """Poll until the BleakClient reports disconnected."""
    while client.is_connected:
        await asyncio.sleep(0.25)