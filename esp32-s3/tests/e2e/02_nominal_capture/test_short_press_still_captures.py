"""
User Story: A short press (release below the long-press threshold) on the
photo button still wakes the device and captures a photo exactly as before -
no regression in the primary capture flow introduced by the new long-press
classifier.

E2E under Wokwi: this test runs under the simulator because the diverged
`simulateDeepSleep()` / `capturePhoto()` loop in main.cpp's
WOKWI_SIMULATION branch keeps the single-press capture behavior for Phase 1
(the long-press advertising window is gated off in Wokwi; long-press tests
live under 02_nominal_capture/test_long_press_opens_ble_window.py and are
bleak-marked for real hardware only).
"""


def test_short_press_still_captures(device):
    """A short button press still triggers photo capture and re-sleep."""
    device.wait_for_serial('Entering deep sleep')
    device.press_shutter_button(duration_ms=300)
    device.wait_for_serial('[BOOT] EXT1 wakeup')
    device.wait_for_serial('SAVED')

    device.run(timeout_ms=15000, scenario_name='short_press_still_captures')

    device.wait_for_boot()
    assert '[BOOT] EXT1 wakeup' in device.serial_log, \
        'EXT1 wakeup not detected'
    assert 'BLE advertising window active' not in device.serial_log, \
        'Short press must NOT open the long-press advertising window'

    device.verify_file_written()
    device.verify_entered_sleep()
    device.verify_no_crash()