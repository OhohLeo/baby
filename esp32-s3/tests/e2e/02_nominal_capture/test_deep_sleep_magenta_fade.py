"""
E2E witness — magenta fade-out runs before deep-sleep entry on the Wokwi sim.

User story: when the device goes to deep sleep, the RGB status LED plays the
blocking magenta fade-out (State::SleepFade) BEFORE the `Entering deep
sleep` log line, because `rgbLed::fadeToSleep()` runs at the top of
`simulateDeepSleep()` (esp32_spec.md §4.5.11 / §6
`02_nominal_capture/test_deep_sleep_magenta_fade.py`).

How the Wokwi sim reaches `simulateDeepSleep()` WITHOUT a button press:
the WOKWI_SIMULATION build path in `setup()` (`main.cpp:383-399`) enters a
diverged `while(true)` loop whose FIRST iteration calls `simulateDeepSleep()`
directly — there is no `loop()` and no idle-timeout wait on the sim path.
`simulateDeepSleep()` (`main.cpp:274-285`) calls `rgbLed::fadeToSleep()`
(emits `rgb: magenta fade-out` + runs the ~255 ms blocking magenta fade),
then `LOG_INFO(TAG_SYS, "Entering deep sleep")`, then `Serial.flush()` and
a blocking `while (digitalRead(BUTTON) == HIGH) delay(10);` wait for the
shutter button to go LOW.

No BLE central exists in the sim, so no Command write can occur during the
fade window — the test additionally asserts that `rgb: command flash` does
NOT appear between the fade log and the sleep log.
"""


def test_deep_sleep_magenta_fade(device):
    """`rgb: magenta fade-out` precedes `Entering deep sleep`; no command flash between."""
    device.wait_for_serial('rgb: magenta fade-out')
    device.wait_for_serial('Entering deep sleep')

    device.run(timeout_ms=8000, scenario_name='deep_sleep_magenta_fade')

    # Ordering: the magenta fade-out must precede the deep-sleep log line,
    # because fadeToSleep() runs at the top of simulateDeepSleep() before the
    # "Entering deep sleep" LOG_INFO. run() already raised if a wait-serial
    # pattern was missing, so both indices are >= 0 here.
    i_fade = device.serial_log.find('rgb: magenta fade-out')
    i_sleep = device.serial_log.find('Entering deep sleep')
    assert i_fade != -1 and i_sleep != -1
    assert i_fade < i_sleep, (
        'Magenta fade-out must precede the "Entering deep sleep" log line '
        f'(fade={i_fade}, sleep={i_sleep})'
    )

    # No Command write reaches the device in the sim (no BLE central), so the
    # command-flash log must NOT appear between the fade and the sleep lines.
    window = device.serial_log[i_fade:i_sleep]
    assert window.find('rgb: command flash') == -1, (
        'A "rgb: command flash" log line appeared between the magenta fade-out '
        'and the deep-sleep entry — no BLE central exists in the sim to issue a '
        'Command write during that window'
    )

    device.verify_no_crash()