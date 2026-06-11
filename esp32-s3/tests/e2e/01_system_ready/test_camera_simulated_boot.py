"""
User Story: System boots in Wokwi simulation mode and identifies camera as simulated.

As a developer,
When I run the firmware in Wokwi CI,
Then it should log CAMERA_SIMULATED and Camera profile: SIMULATED so I can verify
the mock camera path is active.
"""


def test_camera_simulated_boot(device):
    """Verify camera simulation profile is active on Wokwi boot."""
    device.wait_for_serial('Camera profile: SIMULATED')

    device.run(timeout_ms=5000, scenario_name='camera_simulated_boot')

    device.wait_for_boot()
    device.verify_no_crash()

    assert 'Camera profile: SIMULATED' in device.serial_log, \
        'Camera must log SIMULATED profile on Wokwi boot'
    assert 'Entering deep sleep' in device.serial_log, \
        'Device must enter deep sleep after boot'
