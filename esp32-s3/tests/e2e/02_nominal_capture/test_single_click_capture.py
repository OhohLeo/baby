"""
User Story: Single button press triggers photo capture and storage.

As a user,
When I press the shutter button once,
Then the system should lock the button, write a timestamped JPEG to the SD card,
and unlock the button for the next capture.
"""


def test_single_click_capture(device):
    """Verify a single button press results in a photo saved to SD card."""
    # Build scenario: boot → press → release → wait for completion
    device.wait_for_serial('Setup complete')
    device.delay(1000)
    device.press_shutter_button(duration_ms=200)
    device.wait_for_serial('Button re-enabled')
    
    # Execute
    device.run(timeout_ms=10000, scenario_name='single_click_capture')
    
    # Assertions (chronological order)
    device.wait_for_boot()
    
    # Button press detected
    assert 'Button pressed (falling edge)' in device.serial_log, \
        'Button press not detected'
    
    # Button locked during write
    assert 'Button disabled during write' in device.serial_log, \
        'Button not locked during write'
    
    # File written
    device.verify_file_written()
    
    # Button re-enabled (safety state)
    device.verify_button_reenabled()
    
    # No crash
    device.verify_no_crash()
