"""
User Story: System boots in Wokwi simulation mode and identifies camera as simulated.

As a developer,
When I run the firmware in Wokwi CI,
Then it should log CAMERA_SIMULATED and Camera profile: SIMULATED so I can verify
the mock camera path is active.
"""


def test_camera_simulated_boot(device):
    """Verify camera simulation profile is active on Wokwi boot."""
    device.run(timeout_ms=5000, scenario_name='camera_simulated_boot')

    device.verify_no_crash()

    assert 'Camera profile: SIMULATED' in device.serial_log, \
        'Camera must log SIMULATED profile on Wokwi boot'
