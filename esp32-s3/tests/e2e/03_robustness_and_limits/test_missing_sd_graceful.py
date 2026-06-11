"""
User Story: A button wakeup with no SD card present fails gracefully.

As a user,
When I press the shutter button but the SD card is missing or unreadable,
Then the device should log the SD failure, skip the photo, and still return to
deep sleep cleanly instead of hanging or crashing.
"""

from pathlib import Path

import pytest

# This journey depends on an EXT1 button wakeup to reach the SD-init path, which
# Wokwi cannot simulate (deep-sleep exit comes back as POWERON / cold boot). Kept
# for hardware validation via `./test.sh run`.
WOKWI_NO_EXT1_WAKE = (
    "Wokwi resets the ESP32-S3 as POWERON on deep-sleep exit and does not "
    "deliver EXT1 wakeups or preserve RTC memory; run on hardware instead."
)


@pytest.mark.skip(reason=WOKWI_NO_EXT1_WAKE)
def test_missing_sd_graceful(device):
    """EXT1 wakeup without an SD card logs an error and sleeps anyway."""
    # Use the SD-less wiring (button only, no microSD module).
    diagram = Path(device.project_dir) / 'tests' / 'e2e' / 'diagram_no_sd.json'

    device.wait_for_serial('Entering deep sleep')   # cold boot -> sleep
    device.press_shutter_button(duration_ms=300)    # wake on EXT1
    device.wait_for_serial('SD init failed')        # storage init fails
    device.wait_for_serial('Entering deep sleep')   # graceful re-sleep

    # Execute against the no-SD diagram.
    device.run(timeout_ms=20000, scenario_name='missing_sd_boot',
               diagram_file=str(diagram))

    # Assertions
    device.wait_for_boot()
    device.verify_error_log(r'SD init failed')

    # No photo could be saved, but the device must still sleep without crashing.
    assert 'SAVED' not in device.serial_log, \
        'No photo should be saved when the SD card is missing'
    device.verify_entered_sleep()
    device.verify_no_crash()
