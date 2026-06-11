"""
User Story: A shutter-button press wakes the sleeping device, which captures a
photo to the SD card and goes back to sleep.

As a user,
When I press the shutter button while the device is in deep sleep,
Then the device should wake via EXT1, save photo_<N>.jpg to the SD card,
and return to deep sleep ready for the next press.
"""

import pytest

# Wokwi simulates esp_deep_sleep_start() as a power-on reset: it does not deliver
# EXT1 GPIO wakeups, report a deep-sleep wake cause, or preserve RTC memory (the
# boot counter resets to 1 on every cycle). The wake->capture path therefore
# cannot be exercised in simulation; validate it on hardware via `./test.sh run`.
WOKWI_NO_EXT1_WAKE = (
    "Wokwi resets the ESP32-S3 as POWERON on deep-sleep exit and does not "
    "deliver EXT1 wakeups or preserve RTC memory; run on hardware instead."
)


@pytest.mark.skip(reason=WOKWI_NO_EXT1_WAKE)
def test_button_wake_capture(device):
    """Button press wakes the device, captures a photo, and re-sleeps."""
    # Cold boot first puts the device to sleep, then the press wakes it.
    device.wait_for_serial('Entering deep sleep')
    device.press_shutter_button(duration_ms=300)
    device.wait_for_serial('[BOOT] EXT1 wakeup')
    device.wait_for_serial('SAVED')

    # Execute
    device.run(timeout_ms=15000, scenario_name='button_wake_capture')

    # Assertions
    device.wait_for_boot()
    assert '[BOOT] EXT1 wakeup' in device.serial_log, \
        'EXT1 wakeup not detected'

    # photo_NNNNNN.jpg written to SD, then graceful re-sleep, no crash.
    device.verify_file_written()
    device.verify_entered_sleep()
    device.verify_no_crash()
