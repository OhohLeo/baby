"""
User Story: Rapid button presses during write are safely ignored.

As a user,
When I spam the shutter button during an ongoing write operation,
Then the system should process only the first capture and ignore subsequent
presses without crashing or corrupting storage.
"""


def test_button_spamming(device):
    """Verify rapid button presses don't crash or corrupt storage."""
    # Build scenario: boot → press → spam → wait for completion
    device.wait_for_serial('Setup complete')
    device.delay(1000)
    
    # First press (will trigger capture)
    device.press_shutter_button(duration_ms=200)
    
    # Spam additional presses during write
    for _ in range(5):
        device.delay(50)
        device.press_shutter_button(duration_ms=50)
    
    # Wait for first capture to complete
    device.wait_for_serial('Button re-enabled')
    
    # Execute
    device.run(timeout_ms=15000, scenario_name='button_spamming')
    
    # Assertions
    device.wait_for_boot()
    
    # At least one file was written successfully
    device.verify_file_written()
    
    # Button was re-enabled (system recovered)
    device.verify_button_reenabled()
    
    # No crash or corruption
    device.verify_no_crash()
    
    # Count successful writes (should be exactly 1)
    import re
    write_count = len(re.findall(r"IMG_\d{8}_\d{6}\.jpg.*written", device.serial_log))
    assert write_count == 1, f'Expected 1 write, found {write_count}'
