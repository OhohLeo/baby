"""
User Story: System boots without SD card and handles error gracefully.

As a user,
When I power on the device without an SD card,
Then the system should log an error and remain in a stable (non-crashing) state.
"""

from pathlib import Path


def test_missing_sd_boot(device, project_dir):
    """Verify system boots without SD card and logs error gracefully."""
    diagram_no_sd = project_dir / 'tests' / 'e2e' / 'diagram_no_sd.json'
    
    # Build scenario: wait for setup to complete (even with error)
    device.wait_for_serial('Setup complete')
    
    # Execute with no-SD diagram
    device.run(
        timeout_ms=5000,
        scenario_name='missing_sd_boot',
        diagram_file=str(diagram_no_sd)
    )
    
    # Assertions
    device.verify_error_log(r'SD card initialization failed')
    device.verify_no_crash()
    
    # Verify setup completed despite error
    assert 'Setup complete' in device.serial_log, 'Setup did not complete'
