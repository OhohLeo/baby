"""Run the real RGB state machine with a host GPIO/LEDC model (no board)."""
from pathlib import Path
import subprocess
import tempfile
import unittest

FIRMWARE = Path(__file__).resolve().parents[1]

ARDUINO = r"""
#pragma once
#include <cstdint>
constexpr int LOW = 0, HIGH = 1, OUTPUT = 1;
constexpr int ESP_OK = 0;
using gpio_num_t = int;
inline uint32_t clockMs = 0;
inline uint32_t duty[16] = {};
inline int channel[49], level[49] = {}, heldLevel[49] = {};
inline bool held[49] = {}, sleepHold = false, sawWhite = false;
inline int offLevel = 0;
inline void checkWhite() {
    int lit = 0;
    for (int ch : {4, 5, 6}) {
        lit += offLevel ? duty[ch] < 255 : duty[ch] > 0;
    }
    if (lit == 3) sawWhite = true;
}
inline unsigned long millis() { return clockMs; }
inline void delay(uint32_t ms) { checkWhite(); clockMs += ms; }
inline uint32_t ledcSetup(uint8_t, uint32_t freq, uint8_t) { return freq; }
inline void ledcAttachPin(uint8_t pin, uint8_t ch) { channel[pin] = ch; }
inline void ledcDetachPin(uint8_t pin) { channel[pin] = -1; }
inline void ledcWrite(uint8_t ch, uint32_t value) {
    duty[ch] = value;
}
inline void pinMode(uint8_t, int) {}
inline void digitalWrite(uint8_t pin, int value) { level[pin] = value; }
inline int gpio_hold_en(gpio_num_t pin) {
    held[pin] = true;
    heldLevel[pin] = level[pin];
    return 0;
}
inline int gpio_hold_dis(gpio_num_t pin) { held[pin] = false; return 0; }
inline void gpio_deep_sleep_hold_en() { sleepHold = true; }
inline void gpio_deep_sleep_hold_dis() { sleepHold = false; }
"""

HARNESS = r"""
#include <cassert>
#include <cstdlib>
#include <initializer_list>
#include <Arduino.h>
#include "Config.h"
#include "RgbLed.h"
#include "CooperativeWait.h"
int main() {
#ifdef RGB_LED_COMMON_ANODE
    offLevel = 1;
    for (auto& value : duty) value = 255;
#endif
    for (auto& value : channel) value = -1;
    rgbLed::init();
    // Visit every lifecycle state, including blocking animations. Observe
    // output during each delay so a blocking boot flash also fails the test.
    for (int state = 0; state <= static_cast<int>(rgbLed::State::SleepFade); ++state) {
        rgbLed::set(static_cast<rgbLed::State>(state));
        checkWhite();
        for (int tick = 0; tick < 10; ++tick) {
            delay(100);
            rgbLed::tick();
        }
    }
    rgbLed::flashCommand();
    checkWhite();
    assert(!sawWhite && "a lifecycle state lit all three RGB channels");
    SLEEP_CHECK
}
"""


class RgbLedHostTest(unittest.TestCase):
    def run_model(self, flags=(), sleep_check=""):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            (directory / "Arduino.h").write_text(ARDUINO)
            (directory / "driver").mkdir()
            (directory / "driver/gpio.h").write_text('#include <Arduino.h>\n')
            source = directory / "test.cpp"
            source.write_text(HARNESS.replace("SLEEP_CHECK", sleep_check))
            binary = directory / "test"
            result = subprocess.run([
                "g++", "-std=c++17", "-include", "initializer_list", *flags,
                "-I", str(directory), "-I", str(FIRMWARE / "include"),
                "-I", str(FIRMWARE / "lib/RgbLed"),
                "-I", str(FIRMWARE / "lib/BatteryModel"),
                "-I", str(FIRMWARE / "lib/CooperativeWait"),
                "-I", str(FIRMWARE / "lib/Logger"), str(source),
                str(FIRMWARE / "lib/RgbLed/RgbLed.cpp"),
                str(FIRMWARE / "lib/CooperativeWait/CooperativeWait.cpp"), "-o", str(binary),
            ], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            result = subprocess.run([str(binary)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_battery_breathing_overlays_connection_colour(self):
        check = r"""
        uint8_t r,g,b;
        cooperativeWait::setPump(rgbLed::tick);
        rgbLed::onBleConnected();
        clockMs = 0;
        rgbLed::setBatteryCue(battery::Cue::Charging);
        // Charge: the connection colour fades smoothly to dark and back.
        rgbLed::dutiesForTest(r,g,b); assert(r==0 && g==0 && b==255);
        cooperativeWait::wait(375, millis, delay);
        rgbLed::dutiesForTest(r,g,b); assert(r==0 && g==0 && b>40 && b<120);
        cooperativeWait::wait(375, millis, delay);
        rgbLed::dutiesForTest(r,g,b); assert(r==0 && g==0 && b<5);
        cooperativeWait::wait(750, millis, delay);
        rgbLed::dutiesForTest(r,g,b); assert(r==0 && g==0 && b==255);
        // No abrupt step: consecutive 10 ms samples move by a small amount.
        clockMs = 4000; rgbLed::tick(); rgbLed::dutiesForTest(r,g,b);
        int previous=b;
        for (int k=0;k<150;++k) {
            cooperativeWait::wait(10, millis, delay);
            rgbLed::dutiesForTest(r,g,b);
            assert(std::abs(int(b)-previous) <= 12); previous=b;
        }
        // Between breaths the connection colour and command flashes show.
        clockMs = 8000 + 2000; rgbLed::tick();
        rgbLed::onWifiConnected();
        rgbLed::dutiesForTest(r,g,b); assert(r==0 && g==255 && b==0);
        rgbLed::flashCommand();
        rgbLed::dutiesForTest(r,g,b); assert(r==255 && g==255 && b==0);
        cooperativeWait::wait(200, millis, delay);
        rgbLed::dutiesForTest(r,g,b); assert(r==0 && g==255 && b==0);
        // No colour (LED off): the same breath, in white.
        rgbLed::set(rgbLed::State::Off);
        clockMs = 12000 + 750; rgbLed::tick();
        rgbLed::dutiesForTest(r,g,b); assert(r>250 && g>250 && b>250);
        clockMs = 12000 + 2000; rgbLed::tick();
        rgbLed::dutiesForTest(r,g,b); assert(r==0 && g==0 && b==0);
        // Low battery: the same breath, towards red.
        rgbLed::onWifiConnected();
        clockMs = 16000;  // a cue change restarts the breath from full colour
        rgbLed::setBatteryCue(battery::Cue::Low);
        clockMs = 16000 + 750; rgbLed::tick();
        rgbLed::dutiesForTest(r,g,b); assert(r>250 && g<5 && b==0);
        clockMs = 16000 + 2000; rgbLed::tick();
        rgbLed::dutiesForTest(r,g,b); assert(r==0 && g==255 && b==0);
        rgbLed::setBatteryCue(battery::Cue::None);
        clockMs = 20000 + 750; rgbLed::tick();
        rgbLed::dutiesForTest(r,g,b); assert(r==0 && g==255 && b==0);
        // The sleep fade is never overridden, and sleep holds the LED dark.
        rgbLed::setBatteryCue(battery::Cue::Charging);
        sawWhite = false;
        rgbLed::fadeToSleep();
        assert(!sawWhite);
        rgbLed::prepareForSleep(false);
        for (auto pin : {cfg::RgbPins::RGB_R,cfg::RgbPins::RGB_G,cfg::RgbPins::RGB_B})
            assert(held[pin] && heldLevel[pin] == offLevel);
        """
        for flags in [("-DBOARD_WAVESHARE_POC=1",),
                      ("-DBOARD_WAVESHARE_POC=1","-DRGB_LED_COMMON_ANODE=1")]:
            with self.subTest(flags=flags): self.run_model(flags,check)

    def test_no_lifecycle_state_emits_white(self):
        self.run_model()

    def test_sleep_stays_dark_and_wake_restores_status_colours(self):
        sleep_check = r"""
        uint8_t r, g, b;
        rgbLed::dutiesForTest(r, g, b);
        assert(r == 255 && g == 255 && b == 0); // commands are yellow
        rgbLed::onBleConnected();
        rgbLed::prepareForSleep();
        assert(rgbLed::stateForTest() == rgbLed::State::Off);
        rgbLed::onBleConnected();
        rgbLed::onWifiConnected();
        rgbLed::flashCommand();
        rgbLed::tick();
        rgbLed::dutiesForTest(r, g, b);
        assert(r == 0 && g == 0 && b == 0); // late callbacks stay dark
        assert(sleepHold);
        for (auto pin : {cfg::RgbPins::RGB_R, cfg::RgbPins::RGB_G, cfg::RgbPins::RGB_B}) {
            // With PWM stopped and its clocks lost, only a held static
            // output retains the intended level throughout deep sleep.
            assert(channel[pin] == -1);
            assert(held[pin] && heldLevel[pin] == offLevel);
        }
        rgbLed::resetDefaultsForTest(); // RAM resets; pad holds survive wake
        rgbLed::init();
        assert(!sleepHold);
        for (auto pin : {cfg::RgbPins::RGB_R, cfg::RgbPins::RGB_G, cfg::RgbPins::RGB_B}) {
            assert(!held[pin] && channel[pin] >= 0 && level[pin] == offLevel);
        }
        rgbLed::onBleConnected();
        rgbLed::dutiesForTest(r, g, b);
        assert(r == 0 && g == 0 && b == 255);
        rgbLed::flashCommand();
        rgbLed::dutiesForTest(r, g, b);
        assert(r == 255 && g == 255 && b == 0);
        """
        for flags in [(), ("-DBOARD_WAVESHARE_POC=1",),
                      ("-DRGB_LED_COMMON_ANODE=1",),
                      ("-DBOARD_WAVESHARE_POC=1", "-DRGB_LED_COMMON_ANODE=1")]:
            with self.subTest(flags=flags):
                self.run_model(flags, sleep_check)


if __name__ == "__main__":
    unittest.main()
