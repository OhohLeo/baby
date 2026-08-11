"""
E2E witness — repeated window-open triggers are idempotent (bounce class).

User Story: a button that bounces (rapid press-release jitter followed by a
sustained hold) still yields exactly one usable advertising window — no
double fires, no wedged radio.

Unattended form (exclusive-energy-modes bench): true GPIO bounce needs a
finger or an actuator jig — the debounce CLASSIFIER (2 s threshold, jitter
tolerance) is covered by the `test_button_press` unit suite. What this
witness covers end-to-end is the bounce CONSEQUENCE at the radio layer:
firing the long-press action several times in quick succession (via its
serial twin `BLE_WINDOW`, same `openBleWindowOrForceLow()` path) must leave
the device advertising and discoverable — repeated triggers are idempotent,
never a teardown/re-init wedge.

Manual runbook (physical variant, operator at the bench):
  1. Flash the realhw firmware: `./build.sh --deploy`
  2. Let the device enter deep sleep.
  3. Tap-and-hold the BOOT button with a quick pre-jitter: tap 3 times in
     < 1 second total, then keep holding for >= 2 more seconds.
  4. Within the 2-min advertising window, run this witness — it must
     discover the device.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import glob
import time

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    DEVICE_NAME,
    DEFAULT_SCAN_TIMEOUT,
    SERIAL_BAUD,
    SERIAL_WAKE_TOKEN,
    _bleak_available,
    serial_bench_wake,
)

try:
    from bleak import BleakScanner
except ImportError:  # pragma: no cover
    BleakScanner = None  # type: ignore[assignment]

try:
    import serial as pyserial
except ImportError:  # pragma: no cover
    pyserial = None  # type: ignore[assignment]


def _spam_wake_token(times: int, gap_s: float) -> bool:
    """Write the BLE_WINDOW escape `times` times in quick succession."""
    if pyserial is None:
        return False
    for port in sorted(glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*")):
        try:
            with pyserial.Serial(port, SERIAL_BAUD, timeout=1) as ser:
                for _ in range(times):
                    ser.write(SERIAL_WAKE_TOKEN)
                    ser.flush()
                    time.sleep(gap_s)
            return True
        except (OSError, pyserial.SerialException):
            continue
    return False


@pytest.mark.asyncio
async def test_long_press_bounce():
    """Rapid repeated window-open triggers still leave `baby` discoverable."""
    if not _bleak_available():
        pytest.fail("bleak not installed — install with: pip install bleak")

    # Wake normally first (reset + escape), then bounce: three more triggers
    # back to back while the device is already advertising.
    if not serial_bench_wake():
        pytest.fail(
            "serial bench wake unavailable (no /dev/ttyACM*|ttyUSB* port or "
            "pyserial missing) — connect the board over USB, or use the "
            "manual runbook in this file's docstring."
        )
    assert _spam_wake_token(times=3, gap_s=0.2), "could not write bounce triggers"

    device = await BleakScanner.find_device_by_name(
        DEVICE_NAME, timeout=DEFAULT_SCAN_TIMEOUT
    )
    assert device is not None, (
        f"Device '{DEVICE_NAME}' not found within {DEFAULT_SCAN_TIMEOUT}s after "
        "repeated BLE_WINDOW triggers — repeated window opens must be idempotent."
    )
