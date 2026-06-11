"""
User Story: On a cold (power-on) boot the device arms its wakeup source and
returns to deep sleep without capturing a photo.

As a user,
When I power on the device,
Then it should log a cold boot, configure the button wakeup, and immediately
enter deep sleep so the battery is preserved until I press the shutter.
"""


def test_cold_boot_sleeps(device):
    """Cold boot: arms EXT1 wakeup and sleeps, with no photo captured."""
    # Build scenario: power on and observe the cold-boot -> sleep path.
    device.wait_for_serial('[BOOT] cold boot')
    device.wait_for_serial('Entering deep sleep')

    # Execute
    device.run(timeout_ms=5000, scenario_name='cold_boot_sleep')

    # Assertions
    device.wait_for_boot()
    device.verify_entered_sleep()
    device.verify_no_crash()

    # No photo should be written on a cold boot (only on EXT1 wakeup).
    assert 'SAVED' not in device.serial_log, \
        'Photo must not be captured on cold boot'
