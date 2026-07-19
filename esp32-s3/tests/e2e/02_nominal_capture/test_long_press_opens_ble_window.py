"""
E2E witness — long-press wake opens the 2-minute BLE advertising window.

User Story: when the device is in deep sleep and the user holds the photo
button for >= 2 seconds, the device wakes, skips photo capture, and starts
advertising as `baby` for a 2-minute window. A real ESP32-S3 (running the
`realhw` firmware, not the Wokwi-sim branch) must be present and the user
must trigger the long-press mechanically before this witness runs.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.

Manual runbook (when no automated button-press rig is connected):
  1. Flash the realhw firmware: `./build.sh --deploy`
  2. Power the device, let it enter deep sleep (wait for the
     "Entering deep sleep" log on the serial monitor).
  3. Press and HOLD the BOOT button (GPIO 0) for at least 2 seconds, then
     release.
  4. Within 2 seconds of release, run this witness. It must discover the
     device advertising as `baby` within the 2-minute window.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import DEVICE_NAME, DEFAULT_SCAN_TIMEOUT, _bleak_available

try:
    from bleak import BleakScanner
except ImportError:  # pragma: no cover
    BleakScanner = None  # type: ignore[assignment]


@pytest.mark.asyncio
async def test_long_press_opens_ble_window():
    """After a 2s long-press wake the device advertises as `baby` for 2 min."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    # The user is expected to have triggered the long-press before invoking
    # the test. Discovery within the default scan timeout proves the
    # advertising window is open.
    loop = asyncio.get_event_loop()
    device = await BleakScanner.find_device_by_name(
        DEVICE_NAME, timeout=DEFAULT_SCAN_TIMEOUT
    )
    assert device is not None, (
        f"Device '{DEVICE_NAME}' not found within {DEFAULT_SCAN_TIMEOUT}s — "
        "ensure the long-press wake was triggered within the 2-min window."
    )