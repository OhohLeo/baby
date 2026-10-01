#include "PocHardware.h"

#if defined(BOARD_WAVESHARE_POC)

#include <Arduino.h>
#include <Wire.h>
#include <driver/rtc_io.h>

#include <cstdio>

#include "Config.h"

namespace pocHardware {
namespace {

constexpr uint8_t kRtcSeconds = 0x04;

bool s_initialized = false;
bool s_ready = false;
bool s_gpioReady = false;

bool readRegisters(uint8_t address, uint8_t reg, uint8_t* out, size_t count) {
    Wire.beginTransmission(address);
    Wire.write(reg);
    if (Wire.endTransmission(false) != 0) return false;
    if (Wire.requestFrom(address, static_cast<uint8_t>(count)) != count) return false;
    for (size_t i = 0; i < count; ++i) out[i] = static_cast<uint8_t>(Wire.read());
    return true;
}

bool readRegister(uint8_t address, uint8_t reg, uint8_t& out) {
    return readRegisters(address, reg, &out, 1);
}

uint8_t fromBcd(uint8_t value) {
    return static_cast<uint8_t>(((value >> 4U) * 10U) + (value & 0x0FU));
}

bool validBcd(uint8_t value) { return (value & 0x0FU) <= 9 && ((value >> 4U) & 0x0FU) <= 9; }

}  // namespace

bool init() {
    if (s_initialized) return s_ready;
    s_initialized = true;
    const gpio_num_t returnPin = static_cast<gpio_num_t>(cfg::ButtonPins::BUTTON_RETURN);
    (void)rtc_gpio_hold_dis(returnPin);
    (void)rtc_gpio_deinit(returnPin);
    digitalWrite(cfg::ButtonPins::BUTTON_RETURN, LOW);
    pinMode(cfg::ButtonPins::BUTTON_RETURN, OUTPUT);
    pinMode(cfg::ButtonPins::BUTTON, INPUT_PULLUP);
    s_gpioReady = true;
    if (!Wire.begin(cfg::I2cPins::I2C_SDA, cfg::I2cPins::I2C_SCL, cfg::I2C_FREQUENCY_HZ)) {
        return false;
    }
    s_ready = true;
    return true;
}

bool ready() { return s_ready; }

bool buttonHeld() {
    if (!s_gpioReady) (void)init();
    if (!s_gpioReady) return false;
    return digitalRead(cfg::ButtonPins::BUTTON) == LOW;
}

bool prepareButtonWakeReturn() {
    const gpio_num_t returnPin = static_cast<gpio_num_t>(cfg::ButtonPins::BUTTON_RETURN);
    return rtc_gpio_init(returnPin) == ESP_OK &&
           rtc_gpio_set_direction(returnPin, RTC_GPIO_MODE_OUTPUT_ONLY) == ESP_OK &&
           rtc_gpio_set_level(returnPin, 0) == ESP_OK && rtc_gpio_hold_en(returnPin) == ESP_OK;
}

bool readRtc(DateTime& out) {
    if (!s_ready && !init()) return false;
    uint8_t raw[7] = {};
    if (!readRegisters(cfg::PCF85063A_ADDRESS, kRtcSeconds, raw, sizeof(raw))) return false;
    if ((raw[0] & 0x80U) != 0) return false;  // VL: oscillator integrity not guaranteed

    const uint8_t secondBcd = raw[0] & 0x7FU;
    const uint8_t minuteBcd = raw[1] & 0x7FU;
    const uint8_t hourBcd = raw[2] & 0x3FU;
    const uint8_t dayBcd = raw[3] & 0x3FU;
    const uint8_t monthBcd = raw[5] & 0x1FU;
    const uint8_t yearBcd = raw[6];
    if (!validBcd(secondBcd) || !validBcd(minuteBcd) || !validBcd(hourBcd) || !validBcd(dayBcd) ||
        !validBcd(monthBcd) || !validBcd(yearBcd)) {
        return false;
    }
    out = {static_cast<uint16_t>(2000U + fromBcd(yearBcd)),
           fromBcd(monthBcd),
           fromBcd(dayBcd),
           fromBcd(hourBcd),
           fromBcd(minuteBcd),
           fromBcd(secondBcd)};
    return out.month >= 1 && out.month <= 12 && out.day >= 1 && out.day <= 31 && out.hour <= 23 &&
           out.minute <= 59 && out.second <= 59;
}

bool formatIso8601(const DateTime& value, char* out, size_t outSize) {
    if (out == nullptr || outSize == 0) return false;
    const int written =
        snprintf(out, outSize, "%04u-%02u-%02uT%02u:%02u:%02u", static_cast<unsigned>(value.year),
                 static_cast<unsigned>(value.month), static_cast<unsigned>(value.day),
                 static_cast<unsigned>(value.hour), static_cast<unsigned>(value.minute),
                 static_cast<unsigned>(value.second));
    return written > 0 && static_cast<size_t>(written) < outSize;
}

}  // namespace pocHardware

#else

namespace pocHardware {
bool init() { return true; }
bool ready() { return true; }
bool buttonHeld() { return false; }
bool prepareButtonWakeReturn() { return true; }
bool readRtc(DateTime&) { return false; }
bool formatIso8601(const DateTime&, char*, size_t) { return false; }
}  // namespace pocHardware

#endif
