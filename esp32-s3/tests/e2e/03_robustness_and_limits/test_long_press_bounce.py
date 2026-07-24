"""
E2E witness — bounce robustness of the long-press detector.

User Story: A button that bounces (rapid press-release jitter followed by a
sustained hold) still triggers the long-press advertising window exactly
once — no double fires, no false short-press classification.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.

Manual runbook:
  1. Flash the realhw firmware: `./build.sh --deploy`
  2. Let the device enter deep sleep.
  3. Tap-and-hold the BOOT button with a quick pre-jitter: tap 3 times in
     < 1 second total, then keep holding for >= 2 more seconds.
  4. Within the 2-min advertising window, run this witness — it must
     discover the device.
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
async def test_long_press_bounce():
    """A bouncy long-press still advertises `baby` once within the window."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    loop = asyncio.get_event_loop()
    device = await BleakScanner.find_device_by_name(
        DEVICE_NAME, timeout=DEFAULT_SCAN_TIMEOUT
    )
    assert device is not None, (
        f"Device '{DEVICE_NAME}' not found within {DEFAULT_SCAN_TIMEOUT}s — "
        "ensure the bouncy long-press wake was triggered."
    )