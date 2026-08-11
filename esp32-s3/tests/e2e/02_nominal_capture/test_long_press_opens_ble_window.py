"""
E2E witness — a long-press-equivalent wake opens the BLE advertising window.

User Story: when the device is in deep sleep and the user holds the photo
button for >= 2 seconds, the device wakes, skips photo capture, and starts
advertising as `baby` for a 2-minute window.

Unattended form (exclusive-energy-modes bench): the firmware treats a
`BLE_WINDOW` line on the USB serial exactly like a physical long press —
same `openBleWindowOrForceLow()` path, including the boot-Wi-Fi-policy
cancellation that keeps a provisioned device from rejoining its home AP and
tearing BLE down seconds later. This witness drives THAT twin: DTR-reset the
board (works from deep sleep), send the escape, and the device must be
discoverable as `baby`. The EXT1 press classifier itself (2 s threshold,
short-vs-long) is covered by the `test_button_press` unit suite; the
physical end-to-end press stays in the manual runbook below.

Manual runbook (physical variant, operator at the bench):
  1. Flash the realhw firmware: `./build.sh --deploy`
  2. Power the device, let it enter deep sleep (wait for the
     "Entering deep sleep" log on the serial monitor).
  3. Press and HOLD the BOOT button (GPIO 0) for at least 2 seconds, then
     release.
  4. Within 2 seconds of release, run this witness. It must discover the
     device advertising as `baby` within the 2-minute window.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    DEVICE_NAME,
    DEFAULT_SCAN_TIMEOUT,
    _bleak_available,
    serial_bench_wake,
)

try:
    from bleak import BleakScanner
except ImportError:  # pragma: no cover
    BleakScanner = None  # type: ignore[assignment]


@pytest.mark.asyncio
async def test_long_press_opens_ble_window():
    """After a long-press-equivalent wake the device advertises as `baby`."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    woke = serial_bench_wake()
    if not woke:
        pytest.fail(
            "serial bench wake unavailable (no /dev/ttyACM*|ttyUSB* port or "
            "pyserial missing) — connect the board over USB, or use the "
            "manual runbook in this file's docstring."
        )

    device = await BleakScanner.find_device_by_name(
        DEVICE_NAME, timeout=DEFAULT_SCAN_TIMEOUT
    )
    assert device is not None, (
        f"Device '{DEVICE_NAME}' not found within {DEFAULT_SCAN_TIMEOUT}s of "
        "the BLE_WINDOW wake — the advertising window did not open."
    )
