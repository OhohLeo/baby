#include <Arduino.h>
#include <unity.h>

#include "Config.h"
#include "RgbLed.h"

using rgbLed::State;

// Deterministic fake clock — tests drive `fakeNow` directly without real
// delay, so the blinker / flash timing is exercised instantly.
static uint32_t fakeNow = 0;
static uint32_t fakeNowFn() { return fakeNow; }

// Stub-friendly init: the on-target test env (wokwi/realhw) links the real
// Arduino-ESP32 v2.0.17 LEDC API (ledcSetup / ledcAttachPin / ledcWrite),
// which is channel-keyed. No LEDC stub is needed — mirroring how
// test_ble_connectivity pulls the real NimBLE stack. Duties are verified
// read-back via the `dutiesForTest` seam on the module (NOT `ledcRead`,
// whose behaviour differs between Wokwi and real hardware).
//
// Common-cathode is the default (no -DRGB_LED_COMMON_ANODE here), so the
// logical brightness stored by `writeChannels()` equals the physical duty.

static void resetWithDefaults() {
    rgbLed::resetDefaultsForTest();
    rgbLed::setNowFnForTest(fakeNowFn);
    fakeNow = 0;
}

// Duty spies read the module's intended brightness via the `dutiesForTest`
// seam rather than `ledcRead(channel)`: Wokwi's LEDC emulation does not
// faithfully echo `ledcWrite` (it returns 0 after a 255 write, and 256
// instead of 255 at full duty), and real-hardware `ledcRead` rounding can
// vary too. The seam exposes the *logical* brightness the module asked for,
// which is what the state-machine logic owns. With the default
// common-cathode build, the logical brightness equals the physical duty.
static uint32_t readDutyR() {
    uint8_t r, g, b;
    rgbLed::dutiesForTest(r, g, b);
    return r;
}
static uint32_t readDutyG() {
    uint8_t r, g, b;
    rgbLed::dutiesForTest(r, g, b);
    return g;
}
static uint32_t readDutyB() {
    uint8_t r, g, b;
    rgbLed::dutiesForTest(r, g, b);
    return b;
}

// ---------------------------------------------------------------------------
// (v) Channel-constant regression guard (esp32_spec.md §8 risk mitigation)
// ---------------------------------------------------------------------------

void test_channel_constants_are_4_5_6() {
    // Channels 0/1/2 would collide with the camera's LEDC_CHANNEL_0/TIMER_0
    // (the 20 MHz XCLK on GPIO 15). Catch a regression at test time.
    TEST_ASSERT_EQUAL(4, static_cast<int>(cfg::RgbLedcChannels::CH_RED));
    TEST_ASSERT_EQUAL(5, static_cast<int>(cfg::RgbLedcChannels::CH_GREEN));
    TEST_ASSERT_EQUAL(6, static_cast<int>(cfg::RgbLedcChannels::CH_BLUE));
}

// ---------------------------------------------------------------------------
// (i) BleAdvertising blink toggles blue duty on/off at the §4.4 cadence
// ---------------------------------------------------------------------------

void test_advertising_blink_toggles_blue_duty() {
    resetWithDefaults();
    rgbLed::init();
    TEST_ASSERT_TRUE(rgbLed::stateForTest() == State::Off ||
                     rgbLed::stateForTest() == State::BleAdvertising);

    fakeNow = 0;
    rgbLed::onBleAdvertisingStart();
    TEST_ASSERT_EQUAL(static_cast<int>(State::BleAdvertising),
                      static_cast<int>(rgbLed::stateForTest()));
    // After set(BleAdvertising), channels were written dark (off-half start).
    TEST_ASSERT_EQUAL(0, readDutyB());

    // First tick emits the §6 advertising-blink log line; no phase flip yet
    // (0 ms elapsed < 400 ms off-half).
    rgbLed::tick();

    // Advance to the end of the off-half → flip to on-half, blue duty = max.
    fakeNow = 400;  // kAdvBlinkOffMs
    rgbLed::tick();
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyB());
    TEST_ASSERT_EQUAL(0, readDutyR());
    TEST_ASSERT_EQUAL(0, readDutyG());
    TEST_ASSERT_EQUAL(static_cast<int>(State::BleAdvertising),
                      static_cast<int>(rgbLed::stateForTest()));

    // Advance to the end of the on-half → flip back to off-half, dark.
    fakeNow = 800;  // kAdvBlinkOffMs + kAdvBlinkOnMs
    rgbLed::tick();
    TEST_ASSERT_EQUAL(0, readDutyB());
    TEST_ASSERT_EQUAL(static_cast<int>(State::BleAdvertising),
                      static_cast<int>(rgbLed::stateForTest()));
}

// ---------------------------------------------------------------------------
// (ii) CommandFlash auto-reverts to BleConnected after kCmdFlashMs
// ---------------------------------------------------------------------------

void test_command_flash_reverts_to_connected() {
    resetWithDefaults();
    rgbLed::init();

    fakeNow = 0;
    rgbLed::onBleConnected();
    TEST_ASSERT_EQUAL(static_cast<int>(State::BleConnected),
                      static_cast<int>(rgbLed::stateForTest()));
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyB());  // solid blue

    rgbLed::flashCommand();
    TEST_ASSERT_EQUAL(static_cast<int>(State::CommandFlash),
                      static_cast<int>(rgbLed::stateForTest()));
    // Yellow flash: red and green at max, blue off.
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyR());
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyG());
    TEST_ASSERT_EQUAL(0, readDutyB());

    // Before kCmdFlashMs: still flashing.
    fakeNow = 50;
    rgbLed::tick();
    TEST_ASSERT_EQUAL(static_cast<int>(State::CommandFlash),
                      static_cast<int>(rgbLed::stateForTest()));

    // At kCmdFlashMs (100): auto-revert to the latched BleConnected state.
    fakeNow = 100;
    rgbLed::tick();
    TEST_ASSERT_EQUAL(static_cast<int>(State::BleConnected),
                      static_cast<int>(rgbLed::stateForTest()));
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyB());  // back to solid blue
    TEST_ASSERT_EQUAL(0, readDutyR());
    TEST_ASSERT_EQUAL(0, readDutyG());
}

// ---------------------------------------------------------------------------
// (iii) CommandFlash auto-reverts to BleAdvertising when pre-flash was adv
// ---------------------------------------------------------------------------

void test_command_flash_reverts_to_advertising() {
    resetWithDefaults();
    rgbLed::init();

    fakeNow = 0;
    rgbLed::onBleAdvertisingStart();
    rgbLed::tick();  // emit advertising-blink log line; dark (off-half)

    // Flip into the on-half so the LED is mid-blink.
    fakeNow = 400;
    rgbLed::tick();
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyB());

    // Command write during advertising → flash. Pre-flash state latched.
    rgbLed::flashCommand();
    TEST_ASSERT_EQUAL(static_cast<int>(State::CommandFlash),
                      static_cast<int>(rgbLed::stateForTest()));
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyR());
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyG());
    TEST_ASSERT_EQUAL(0, readDutyB());

    // After kCmdFlashMs: auto-revert to BleAdvertising (latched).
    fakeNow = 500;  // 400 + 100
    rgbLed::tick();
    TEST_ASSERT_EQUAL(static_cast<int>(State::BleAdvertising),
                      static_cast<int>(rgbLed::stateForTest()));
    // enterSteady(BleAdvertising) resets the phase to off-half and writes dark.
    TEST_ASSERT_EQUAL(0, readDutyB());

    // The advertising-blink log line is NOT re-emitted on auto-revert
    // (s_advBlinkLogged stays true). The next phase flip drives the blink.
    fakeNow = 900;  // 500 + 400 (off-half)
    rgbLed::tick();
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyB());
    TEST_ASSERT_EQUAL(static_cast<int>(State::BleAdvertising),
                      static_cast<int>(rgbLed::stateForTest()));
}

// ---------------------------------------------------------------------------
// Wi-Fi provisioning green blink + solid green when connected
// ---------------------------------------------------------------------------

void test_wifi_provisioning_blink_toggles_green_duty() {
    resetWithDefaults();
    rgbLed::init();

    fakeNow = 0;
    rgbLed::onWifiProvisioning();
    TEST_ASSERT_EQUAL(static_cast<int>(State::WifiProvisioning),
                      static_cast<int>(rgbLed::stateForTest()));
    TEST_ASSERT_EQUAL(0, readDutyG());

    rgbLed::tick();
    fakeNow = 400;
    rgbLed::tick();
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyG());
    TEST_ASSERT_EQUAL(0, readDutyR());
    TEST_ASSERT_EQUAL(0, readDutyB());

    fakeNow = 800;
    rgbLed::tick();
    TEST_ASSERT_EQUAL(0, readDutyG());
}

void test_wifi_connected_is_solid_green() {
    resetWithDefaults();
    rgbLed::init();

    rgbLed::onBleConnected();
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyB());

    rgbLed::onWifiConnected();
    TEST_ASSERT_EQUAL(static_cast<int>(State::WifiConnected),
                      static_cast<int>(rgbLed::stateForTest()));
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyG());
    TEST_ASSERT_EQUAL(0, readDutyR());
    TEST_ASSERT_EQUAL(0, readDutyB());

    // BLE connect must not override solid green while Wi-Fi owns the LED.
    rgbLed::onBleConnected();
    TEST_ASSERT_EQUAL(static_cast<int>(State::WifiConnected),
                      static_cast<int>(rgbLed::stateForTest()));
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyG());

    rgbLed::onWifiIdle(/*bleCentralConnected=*/true);
    TEST_ASSERT_EQUAL(static_cast<int>(State::BleConnected),
                      static_cast<int>(rgbLed::stateForTest()));
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyB());
    TEST_ASSERT_EQUAL(0, readDutyG());
}

void test_command_flash_reverts_to_wifi_connected() {
    resetWithDefaults();
    rgbLed::init();

    fakeNow = 0;
    rgbLed::onWifiConnected();
    rgbLed::flashCommand();
    TEST_ASSERT_EQUAL(static_cast<int>(State::CommandFlash),
                      static_cast<int>(rgbLed::stateForTest()));
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyR());
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyG());
    TEST_ASSERT_EQUAL(0, readDutyB());

    fakeNow = 100;
    rgbLed::tick();
    TEST_ASSERT_EQUAL(static_cast<int>(State::WifiConnected),
                      static_cast<int>(rgbLed::stateForTest()));
    TEST_ASSERT_EQUAL(cfg::RGB_DUTY_MAX, readDutyG());
    TEST_ASSERT_EQUAL(0, readDutyB());
}

// ---------------------------------------------------------------------------
// (iv) init() failure disables the LED; subsequent calls are no-ops
// ---------------------------------------------------------------------------

void test_init_failure_disables_led() {
    resetWithDefaults();
    rgbLed::setForceInitFailForTest(true);
    rgbLed::init();
    // State stays Off; the disabled-LED path is taken (the §6 fail log line
    // is emitted inside init()).
    TEST_ASSERT_EQUAL(static_cast<int>(State::Off), static_cast<int>(rgbLed::stateForTest()));

    // Subsequent setRGB / set / tick / flashCommand are all no-ops: the LED
    // stays transparent and never blocks boot.
    rgbLed::setRGB(255, 255, 255);
    TEST_ASSERT_EQUAL(static_cast<int>(State::Off), static_cast<int>(rgbLed::stateForTest()));

    rgbLed::onBleConnected();  // would normally latch BleConnected
    TEST_ASSERT_EQUAL(static_cast<int>(State::Off), static_cast<int>(rgbLed::stateForTest()));

    fakeNow = 0;
    rgbLed::tick();
    fakeNow = 100;
    rgbLed::tick();
    TEST_ASSERT_EQUAL(static_cast<int>(State::Off), static_cast<int>(rgbLed::stateForTest()));

    rgbLed::flashCommand();
    TEST_ASSERT_EQUAL(static_cast<int>(State::Off), static_cast<int>(rgbLed::stateForTest()));

    // Clear the seam so tearDown's resetDefaultsForTest() returns to a
    // known-good state for the next test.
    rgbLed::setForceInitFailForTest(false);
}

// ---------------------------------------------------------------------------
// Unity harness (mirrors test_button_press.cpp / test_ble_connectivity.cpp)
// ---------------------------------------------------------------------------

void setUp(void) {}
void tearDown(void) {
    // Each test starts clean via resetWithDefaults(). tearDown restores
    // production defaults in case the last test set custom values.
    rgbLed::resetDefaultsForTest();
}

void setup() {
    Serial.begin(115200);
    delay(2000);

    UNITY_BEGIN();
    RUN_TEST(test_channel_constants_are_4_5_6);
    RUN_TEST(test_advertising_blink_toggles_blue_duty);
    RUN_TEST(test_command_flash_reverts_to_connected);
    RUN_TEST(test_command_flash_reverts_to_advertising);
    RUN_TEST(test_wifi_provisioning_blink_toggles_green_duty);
    RUN_TEST(test_wifi_connected_is_solid_green);
    RUN_TEST(test_command_flash_reverts_to_wifi_connected);
    RUN_TEST(test_init_failure_disables_led);
    UNITY_END();
}

void loop() { delay(1000); }
