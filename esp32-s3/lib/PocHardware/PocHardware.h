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

// Drives the SD slot's D3 (expander EXIO2) high. At power-on the CH32V003
// expander pulls it low over the board's 10 k pull-up, and a card that sees
// D3 low at its first command latches SPI mode until power is removed, so
// SD-mode init times out (send_op_cond 0x107). Every other EXIO keeps the
// level it reads back now (CAM_PWDN, BAT_EN, ...); EXIO7 (CHG_DET) stays an
// input. `levelsBefore`/`levelsAfter` get the pin levels read around the
// write, for the boot log; false also when EXIO2 does not read back high.
// Call after init(), before the first SD_MMC.begin().
bool releaseSdD3(uint8_t& levelsBefore, uint8_t& levelsAfter);

// Reads the PCF85063A calendar. Returns false for I2C errors, invalid BCD/ranges
// or when the oscillator-stop (VL) flag says the time cannot be trusted.
bool readRtc(DateTime& out);
bool formatIso8601(const DateTime& value, char* out, size_t outSize);

}  // namespace pocHardware

#endif  // POC_HARDWARE_H
