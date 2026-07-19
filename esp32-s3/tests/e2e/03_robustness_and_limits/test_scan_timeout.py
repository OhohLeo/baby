"""
E2E witness — scan timeout when device is off.

Validates that when the ESP32-S3 is powered off (or out of range), a scan
by name finds nothing within the window. This mirrors the app's
recoverable "device not found" state.

Requires a real ESP32-S3 to be OFF (not Wokwi). Tagged `bleak`.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import DEVICE_NAME, _bleak_available

try:
    from bleak import BleakScanner
except ImportError:  # pragma: no cover
    BleakScanner = None  # type: ignore[assignment]


@pytest.mark.asyncio
async def test_scan_timeout():
    """Scan for `baby` with the device powered off — must find nothing."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    device = await BleakScanner.find_device_by_name(DEVICE_NAME, timeout=5.0)
    if device is not None:
        pytest.skip(
            "Device is powered on and advertising — this test requires the "
            "ESP32-S3 to be OFF or out of range."
        )
    assert device is None, "Expected no device when ESP32-S3 is off"
