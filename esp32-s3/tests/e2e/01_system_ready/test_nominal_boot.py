"""
User Story: System boots with valid SD card and enters ready state.

As a user,
When I power on the device,
Then the system should initialize the SD card and enter an idle, ready state.
"""


def test_nominal_boot(device):
    """Verify system boots successfully with SD card initialized."""
    # Build scenario: just wait for boot completion
    device.wait_for_serial('Setup complete')
    
    # Execute
    device.run(timeout_ms=5000, scenario_name='nominal_boot')
    
    # Assertions
    device.wait_for_boot()
    device.verify_no_crash()
    
    # Verify setup completed
    assert 'Setup complete' in device.serial_log, 'Setup did not complete'
