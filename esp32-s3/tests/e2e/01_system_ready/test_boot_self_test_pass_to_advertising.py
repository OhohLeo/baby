"""
E2E witness — RGB LED self-test pass → advertising-blink visual on boot.

User story: on `setup()` the camera self-test passes (`camera::init()` OK,
or the WOKWI_SIMULATION default path) and the RGB status LED transitions
from the boot white flash into the non-blocking blue advertising blink.

esp32_spec.md §6 (`01_system_ready/test_self_test_pass_to_advertising.py`).

Note on dropped log lines (see negotiation.log line 9 / the commit-3 issue
note for this feature): `rgbLed::init()` + `set(BootFlash)` run BEFORE
`initLogger()` / `Serial.begin()`, so the `"rgb: init ok (ch r=.. g=.. b=..)"`
and `"rgb: boot flash"` log lines are emitted while the logger is not yet
open. `logger::log()` early-returns (Logger.cpp:78) on real hardware and
under Wokwi, so those two lines are intentionally DROPPED from the serial
log. The physical white boot flash still happens on the LED itself; it is
just not observable in serial output. This test therefore asserts on the
later `rgb: self-test verdict (ok=1)` line (logged after `initLogger()`)
and on the `rgb: BLE advertising blink` line emitted by the first
`rgbLed::tick()` call — not on `rgb: boot flash`. See esp32_spec.md §4.5.1
and the resolved issue in negotiation.log for the rationale.

The Wokwi sim continues past these boot-phase lines into its diverged
`while(true)` first iteration, which calls `simulateDeepSleep()` and emits
`rgb: magenta fade-out` then `Entering deep sleep`. That happens AFTER the
self-test verdict + advertising-blink lines asserted here, so it does not
interfere with the ordering check.
"""


def test_boot_self_test_pass_to_advertising(device):
    """Self-test verdict (ok=1) precedes the first advertising-blink log."""
    device.wait_for_serial('rgb: self-test verdict (ok=1)')
    device.wait_for_serial('rgb: BLE advertising blink')

    device.run(timeout_ms=8000, scenario_name='boot_self_test_pass_to_advertising')

    # Ordering: the self-test verdict must precede the first advertising
    # blink entry. find() returns -1 when absent; run() already raised if a
    # wait-serial pattern was missing, so both indices are >= 0 here.
    i_verdict = device.serial_log.find('rgb: self-test verdict (ok=1)')
    i_adv = device.serial_log.find('rgb: BLE advertising blink')
    assert i_verdict != -1 and i_adv != -1
    assert i_verdict < i_adv, (
        'Self-test verdict must precede the first advertising-blink log line '
        f'(verdict={i_verdict}, adv={i_adv})'
    )

    # The self-test failure path must NOT have fired on the default wokwi env
    # (no RGB_LED_FORCE_SELFTEST_FAIL build flag). The init-failure path
    # likewise must not have fired.
    assert 'rgb: self-test FAIL' not in device.serial_log, (
        'Self-test failure log line present on the default (passing) boot path'
    )
    assert 'rgb: channel init failed' not in device.serial_log, (
        'RGB LED channel init failure log line present on the default boot path'
    )

    device.verify_no_crash()