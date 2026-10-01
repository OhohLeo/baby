#ifndef POC_HARDWARE_H
#define POC_HARDWARE_H

#include <cstddef>
#include <cstdint>

namespace pocHardware {

struct DateTime {
    uint16_t year;
    uint8_t month;
    uint8_t day;
    uint8_t hour;
    uint8_t minute;
    uint8_t second;
};

// Initializes the Waveshare GPIO7/GPIO8 I2C bus used by the camera control
// interface and PCF85063A RTC. Also configures the direct POC shutter GPIO.
// Safe to call repeatedly. Non-POC builds get harmless stubs.
bool init();
bool ready();

bool buttonHeld();

// Holds the DC-labelled GPIO low across deep sleep so the TCS-DC button can
// pull the EXT1 shutter input low while the CPU is asleep.
bool prepareButtonWakeReturn();

// Reads the PCF85063A calendar. Returns false for I2C errors, invalid BCD/ranges
// or when the oscillator-stop (VL) flag says the time cannot be trusted.
bool readRtc(DateTime& out);
bool formatIso8601(const DateTime& value, char* out, size_t outSize);

}  // namespace pocHardware

#endif  // POC_HARDWARE_H
