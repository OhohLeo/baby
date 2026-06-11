"""
User Story: A button wakeup with no SD card present fails gracefully.

As a user,
When I press the shutter button but the SD card is missing or unreadable,
Then the device should log the SD failure, skip the photo, and still return to
deep sleep cleanly instead of hanging or crashing.
"""

from pathlib import Path


def test_missing_sd_graceful(device):
    """EXT1 wakeup without an SD card logs an error and sleeps anyway."""
    diagram = Path(device.project_dir) / 'tests' / 'e2e' / 'diagram_no_sd.json'

    device.wait_for_serial('Entering deep sleep')
    device.press_shutter_button(duration_ms=300)
    device.wait_for_serial('SD init failed')
    device.wait_for_serial('Entering deep sleep')

    device.run(timeout_ms=20000, scenario_name='missing_sd_boot',
               diagram_file=str(diagram))

    device.wait_for_boot()
    device.verify_error_log(r'SD init failed')

    assert 'SAVED' not in device.serial_log, \
        'No photo should be saved when the SD card is missing'
    device.verify_entered_sleep()
    device.verify_no_crash()
