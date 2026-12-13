"""
User Story: A photo taken while the time is unknown carries no date.

As a parent,
When I press the shutter before any phone has set the camera's time,
Then the photo is still captured and saved — but undated: no EXIF capture
time and no `taken_at`, never a made-up date (PhotoIndexEntry.taken_at is
ABSENT when the capture time is unknown).

Wokwi only reaches the undated path (no BLE central, no HTTP), which is the
one that must never regress the capture itself.
"""


def test_undated_capture_has_no_exif(device):
    """Button capture with an unknown clock is saved, logged undated, unstamped."""
    device.wait_for_serial('Entering deep sleep')
    device.press_shutter_button(duration_ms=200)
    device.wait_for_serial('[BOOT] EXT1 wakeup')
    device.wait_for_serial('[SAVED]')

    device.run(timeout_ms=15000, scenario_name='undated_capture_has_no_exif')

    device.wait_for_boot()
    log = device.serial_log
    saved = [line for line in log.splitlines() if '[SAVED]' in line]
    assert saved, 'The capture must still be saved with the clock unknown'
    assert all('undated' in line for line in saved), (
        f'An unknown clock must save the photo undated, got: {saved}'
    )
    assert all('taken_at' not in line for line in saved), saved
    assert '[EXIF]' not in log, 'No EXIF capture time may be written while the time is unknown'
    device.verify_file_written()
    device.verify_no_crash()
