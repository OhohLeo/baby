"""
User Story: A shutter-button press wakes the sleeping device, which captures a
photo to the SD card and goes back to sleep.

As a user,
When I press the shutter button while the device is in deep sleep,
Then the device should wake via EXT1, save photo_<N>.jpg to the SD card,
and return to deep sleep ready for the next press.
"""


def test_button_wake_capture(device):
    """Button press wakes the device, captures a photo, and re-sleeps."""
    device.wait_for_serial('Entering deep sleep')
    device.press_shutter_button(duration_ms=300)
    device.wait_for_serial('[BOOT] EXT1 wakeup')
    device.wait_for_serial('SAVED')

    device.run(timeout_ms=15000, scenario_name='button_wake_capture')

    device.wait_for_boot()
    assert '[BOOT] EXT1 wakeup' in device.serial_log, \
        'EXT1 wakeup not detected'

    device.verify_file_written()
    device.verify_entered_sleep()
    device.verify_no_crash()
