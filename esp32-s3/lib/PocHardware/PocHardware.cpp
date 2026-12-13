#include "PocHardware.h"

// --- Pure register codec, every build ----------------------------------------

namespace pocHardware {
namespace {

uint8_t fromBcd(uint8_t value) {
    return static_cast<uint8_t>(((value >> 4U) * 10U) + (value & 0x0FU));
}

uint8_t toBcd(uint8_t value) { return static_cast<uint8_t>(((value / 10U) << 4U) | (value % 10U)); }

bool validBcd(uint8_t value) { return (value & 0x0FU) <= 9 && ((value >> 4U) & 0x0FU) <= 9; }

}  // namespace

RtcRead decodeRtc(const uint8_t raw[RTC_REGISTER_COUNT], DateTime& out) {
    if ((raw[0] & 0x80U) != 0) return RtcRead::Stopped;  // OS: integrity not guaranteed

    const uint8_t secondBcd = raw[0] & 0x7FU;
    const uint8_t minuteBcd = raw[1] & 0x7FU;
    const uint8_t hourBcd = raw[2] & 0x3FU;
    const uint8_t dayBcd = raw[3] & 0x3FU;
    const uint8_t monthBcd = raw[5] & 0x1FU;
    const uint8_t yearBcd = raw[6];
    if (!validBcd(secondBcd) || !validBcd(minuteBcd) || !validBcd(hourBcd) || !validBcd(dayBcd) ||
        !validBcd(monthBcd) || !validBcd(yearBcd)) {
        return RtcRead::Invalid;
    }
    const DateTime v = {static_cast<uint16_t>(2000U + fromBcd(yearBcd)),
                        fromBcd(monthBcd),
                        fromBcd(dayBcd),
                        fromBcd(hourBcd),
                        fromBcd(minuteBcd),
                        fromBcd(secondBcd)};
    if (v.month < 1 || v.month > 12 || v.day < 1 || v.day > 31 || v.hour > 23 || v.minute > 59 ||
        v.second > 59) {
        return RtcRead::Invalid;
    }
    out = v;
    return RtcRead::Ok;
}

bool encodeRtc(const DateTime& v, uint8_t weekday, uint8_t raw[RTC_REGISTER_COUNT]) {
    if (v.year < 2000 || v.year > 2099 || v.month < 1 || v.month > 12 || v.day < 1 || v.day > 31 ||
        v.hour > 23 || v.minute > 59 || v.second > 59 || weekday > 6) {
        return false;
    }
    raw[0] = toBcd(v.second);  // bit 7 (OS) = 0
    raw[1] = toBcd(v.minute);
    raw[2] = toBcd(v.hour);  // 24-hour mode: bits 5..0
    raw[3] = toBcd(v.day);
    raw[4] = weekday;
    raw[5] = toBcd(v.month);
    raw[6] = toBcd(static_cast<uint8_t>(v.year - 2000U));
    return true;
}

bool readRtc(DateTime& out) { return readRtcStatus(out) == RtcRead::Ok; }

}  // namespace pocHardware

#if defined(BOARD_WAVESHARE_POC)

#include <Arduino.h>
#include <Wire.h>
#include <driver/rtc_io.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

#include <cstdio>

#include "BatteryModel.h"
#include "ClockCodec.h"
#include "Config.h"

namespace pocHardware {
namespace {

constexpr uint8_t kRtcSeconds = 0x04;
constexpr uint8_t kExioDirection = 0x02;  // bit = 1 -> output
constexpr uint8_t kExioOutput = 0x03;
constexpr uint8_t kExioInput = 0x04;
constexpr uint8_t kExioSdD3 = 1U << 2U;
constexpr uint8_t kExioChargeDetect = 1U << 7U;
constexpr uint32_t kExioSettleMs = 10;
constexpr int kExioWriteAttempts = 3;

SemaphoreHandle_t s_busMutex = nullptr;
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

bool writeRegister(uint8_t address, uint8_t reg, uint8_t value) {
    Wire.beginTransmission(address);
    Wire.write(reg);
    Wire.write(value);
    return Wire.endTransmission() == 0;
}

// Seconds since the epoch for a calendar value, 0 when it is not a real date.
uint32_t toEpoch(const DateTime& v) {
    const clockCodec::Civil c = {v.year, v.month, v.day, v.hour, v.minute, v.second, 0};
    return clockCodec::fromCivil(c);
}

}  // namespace

bool init() {
    if (s_initialized) return s_ready;
    s_initialized = true;
    s_busMutex = xSemaphoreCreateRecursiveMutex();
    if (s_busMutex == nullptr) return false;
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
    Wire.setTimeOut(50);
    s_ready = true;
    return true;
}

bool ready() { return s_ready; }
BusGuard::BusGuard(uint32_t timeoutMs)
    : held_(s_busMutex != nullptr &&
            xSemaphoreTakeRecursive(s_busMutex, pdMS_TO_TICKS(timeoutMs)) == pdTRUE) {}
BusGuard::~BusGuard() {
    if (held_) xSemaphoreGiveRecursive(s_busMutex);
}

bool ensureBatteryPower() {
    if (!s_ready && !init()) return false;
    BusGuard guard;
    if (!guard.held()) return false;
    constexpr uint8_t bit = 1U << 5U;
    uint8_t direction = 0, outputs = 0;
    if (!readRegister(cfg::IO_EXPANDER_ADDRESS, kExioDirection, direction) ||
        !readRegister(cfg::IO_EXPANDER_ADDRESS, kExioOutput, outputs))
        return false;
    if ((direction & bit) == 0) {
        if (!writeRegister(cfg::IO_EXPANDER_ADDRESS, kExioDirection, direction | bit)) return false;
        delay(kExioSettleMs);
    }
    if ((outputs & bit) != 0) return true;
    for (int attempt = 0; attempt < kExioWriteAttempts; ++attempt) {
        uint8_t actual = 0;
        if (writeRegister(cfg::IO_EXPANDER_ADDRESS, kExioOutput, outputs | bit)) {
            delay(kExioSettleMs);
            if (readRegister(cfg::IO_EXPANDER_ADDRESS, kExioInput, actual) && (actual & bit) != 0)
                return true;
        }
        delay(kExioSettleMs);
    }
    return false;
}

bool readBattery(uint16_t& millivolts, bool& charging) {
    if (!s_ready && !init()) return false;
    BusGuard guard(20);
    if (!guard.held()) return false;
    uint8_t direction = 0;
    if (!readRegister(cfg::IO_EXPANDER_ADDRESS, kExioDirection, direction)) return false;
    if ((direction & kExioChargeDetect) != 0) {
        if (!writeRegister(cfg::IO_EXPANDER_ADDRESS, kExioDirection,
                           static_cast<uint8_t>(direction & ~kExioChargeDetect)))
            return false;
        delay(kExioSettleMs);
    }
    uint8_t raw[2] = {}, input = 0;
    if (!readRegisters(cfg::IO_EXPANDER_ADDRESS, 0x06, raw, sizeof(raw)) ||
        !readRegister(cfg::IO_EXPANDER_ADDRESS, kExioInput, input))
        return false;
    if (!battery::adcToMillivolts(static_cast<uint16_t>(raw[0] | (raw[1] << 8U)), millivolts))
        return false;
    // ETA6098 STAT is inverted by Q1: CHG_DET is HIGH during charging.
    charging = (input & kExioChargeDetect) != 0;
    return true;
}

bool setCameraPower(bool on) {
    if (!s_ready && !init()) return false;
    BusGuard guard;
    if (!guard.held()) return false;
    constexpr uint8_t bit = 1U << 3U;
    uint8_t direction = 0, outputs = 0;
    if (!readRegister(cfg::IO_EXPANDER_ADDRESS, kExioDirection, direction) ||
        !readRegister(cfg::IO_EXPANDER_ADDRESS, kExioOutput, outputs))
        return false;
    if (!writeRegister(cfg::IO_EXPANDER_ADDRESS, kExioDirection,
                       static_cast<uint8_t>((direction | bit) & ~kExioChargeDetect)))
        return false;
    delay(kExioSettleMs);
    outputs = on ? static_cast<uint8_t>(outputs & ~bit) : static_cast<uint8_t>(outputs | bit);
    for (int attempt = 0; attempt < kExioWriteAttempts; ++attempt) {
        uint8_t actual = 0;
        if (writeRegister(cfg::IO_EXPANDER_ADDRESS, kExioOutput, outputs)) {
            delay(kExioSettleMs);
            if (readRegister(cfg::IO_EXPANDER_ADDRESS, kExioInput, actual) &&
                ((actual & bit) == (outputs & bit)))
                return true;
        }
        delay(kExioSettleMs);
    }
    return false;
}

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

bool releaseSdD3(uint8_t& levelsBefore, uint8_t& levelsAfter) {
    if (!s_ready && !init()) return false;
    BusGuard guard;
    if (!guard.held()) return false;
    if (!readRegister(cfg::IO_EXPANDER_ADDRESS, kExioInput, levelsBefore)) return false;
    // The CH32V003 serves I2C in firmware and, on bench, silently dropped the
    // second of two back-to-back register writes: only the first one ever took
    // effect. So every write is followed by a settle delay, and the output
    // write is repeated until EXIO2 reads back high.
    const uint8_t outputs = static_cast<uint8_t>(levelsBefore | kExioSdD3);
    if (!writeRegister(cfg::IO_EXPANDER_ADDRESS, kExioDirection,
                       static_cast<uint8_t>(~kExioChargeDetect))) {
        return false;
    }
    delay(kExioSettleMs);
    for (int attempt = 0; attempt < kExioWriteAttempts; ++attempt) {
        if (writeRegister(cfg::IO_EXPANDER_ADDRESS, kExioOutput, outputs)) {
            delay(kExioSettleMs);
            if (readRegister(cfg::IO_EXPANDER_ADDRESS, kExioInput, levelsAfter) &&
                (levelsAfter & kExioSdD3) != 0) {
                return true;
            }
        }
        delay(kExioSettleMs);
    }
    return false;
}

RtcRead readRtcStatus(DateTime& out) {
    if (!s_ready && !init()) return RtcRead::BusError;
    BusGuard guard;
    if (!guard.held()) return RtcRead::BusError;
    uint8_t raw[RTC_REGISTER_COUNT] = {};
    if (!readRegisters(cfg::PCF85063A_ADDRESS, kRtcSeconds, raw, sizeof(raw))) {
        return RtcRead::BusError;
    }
    return decodeRtc(raw, out);
}

bool writeRtc(const DateTime& v, uint8_t weekday) {
    uint8_t raw[RTC_REGISTER_COUNT] = {};
    if (!encodeRtc(v, weekday, raw)) return false;
    if (!s_ready && !init()) return false;
    // Recursive guard: held across the write and its readRtcStatus check.
    BusGuard guard;
    if (!guard.held()) return false;
    // ONE transaction: the address auto-increments through Seconds..Years, so
    // the calendar is never observable half-written, and it is one command
    // link for the legacy I2C driver to serialise against a concurrent SCCB
    // write to the camera on the same port.
    Wire.beginTransmission(cfg::PCF85063A_ADDRESS);
    Wire.write(kRtcSeconds);
    Wire.write(raw, sizeof(raw));
    if (Wire.endTransmission() != 0) return false;

    DateTime check{};
    if (readRtcStatus(check) != RtcRead::Ok) return false;
    const uint32_t want = toEpoch(v);
    const uint32_t got = toEpoch(check);
    if (want == 0 || got == 0) return false;
    return (got >= want ? got - want : want - got) <= 1;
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
BusGuard::BusGuard(uint32_t) : held_(true) {}
BusGuard::~BusGuard() = default;
bool ensureBatteryPower() { return true; }
bool readBattery(uint16_t&, bool&) { return false; }
bool setCameraPower(bool) { return true; }
bool buttonHeld() { return false; }
bool prepareButtonWakeReturn() { return true; }
bool releaseSdD3(uint8_t& levelsBefore, uint8_t& levelsAfter) {
    levelsBefore = 0;
    levelsAfter = 0;
    return true;
}
RtcRead readRtcStatus(DateTime&) { return RtcRead::BusError; }
bool writeRtc(const DateTime&, uint8_t) { return false; }
bool formatIso8601(const DateTime&, char*, size_t) { return false; }
}  // namespace pocHardware

#endif
