"""
User Story: A board that has never been given the time reports it as
unknown, not as a default date.

As a parent,
When the camera powers on and no phone has ever handed it the time,
Then it must treat the time as unknown (ClockState `set: false`) rather than
invent a 1970 / 2000 date that would end up on photos.

Wokwi: the simulated board has no battery-backed RTC and never receives a
SET_CLOCK (no BLE central, no reachable HTTP), so every boot is the
"never set since power-on" case (esp32_spec.md §6).
"""


def test_clock_unknown_at_cold_boot(device):
    """Cold boot logs `[CLOCK] unknown at boot` and never claims a seeded time."""
    device.wait_for_serial('[BOOT] cold boot')
    device.wait_for_serial('Entering deep sleep')

    device.run(timeout_ms=8000, scenario_name='clock_unknown_at_cold_boot')

    device.wait_for_boot()
    log = device.serial_log
    assert '[CLOCK] unknown at boot' in log, 'Boot must report the clock as unknown'
    assert '[CLOCK] seeded' not in log, 'Nothing may seed the clock on a board without an RTC'
    assert '[CLOCK] known' not in log, 'A never-set clock must not be reported as known'
    # The seeding runs before the camera is initialised, so the wake-path
    # capture always sees its outcome.
    assert log.find('[CLOCK] unknown at boot') < log.find('[BOOT] cold boot'), (
        'Clock seeding must run during setup(), before the boot classification'
    )
    device.verify_no_crash()
