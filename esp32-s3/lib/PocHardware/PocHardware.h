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
// Shared SCCB/RTC/CH32 exclusion; recursive for adapter calls from camera init.
class BusGuard {
   public:
    explicit BusGuard(uint32_t timeoutMs = 100);
    ~BusGuard();
    BusGuard(const BusGuard&) = delete;
    BusGuard& operator=(const BusGuard&) = delete;
    bool held() const { return held_; }

   private:
    bool held_;
};
// Genuine boot only: keep battery PWR latched when USB is removed.
bool ensureBatteryPower();
bool readBattery(uint16_t& millivolts, bool& charging);
bool setCameraPower(bool on);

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

// Outcome of one PCF85063A calendar read. The distinction matters to the boot
// clock seeding (lib/WallClock): an oscillator-stopped RTC means "time
// unknown", whereas a bus error says nothing about the time and lets the
// retained system time stand.
enum class RtcRead : uint8_t {
    Ok,
    Stopped,   // OS (oscillator-stop, a.k.a. VL) flag set: the time cannot be trusted
    BusError,  // no answer on I2C (or a non-POC build, which has no RTC)
    Invalid,   // answered, but a field is not valid BCD or out of range
};

// Number of calendar registers, Seconds (0x04) .. Years (0x0A).
constexpr size_t RTC_REGISTER_COUNT = 7;

// PURE, compiled on every build. Decode the seven registers from 0x04. `out`
// is only written on Ok.
RtcRead decodeRtc(const uint8_t raw[RTC_REGISTER_COUNT], DateTime& out);

// PURE, compiled on every build. Pack `v` (year 2000..2099, 24-hour) and
// `weekday` (0 = Sunday .. 6) for the 0x04 burst. Seconds bit 7 — the OS flag
// — is always written 0, which is what clears an oscillator-stopped condition.
// False for any out-of-range field.
bool encodeRtc(const DateTime& v, uint8_t weekday, uint8_t raw[RTC_REGISTER_COUNT]);

// Reads the PCF85063A calendar. Non-POC builds have no RTC and get BusError.
RtcRead readRtcStatus(DateTime& out);
// readRtcStatus() == Ok.
bool readRtc(DateTime& out);

// Writes the calendar in ONE 7-byte I2C transaction from 0x04, then reads it
// back and returns true only if it reads Ok and within 1 s of `v`. Control_1 /
// Control_2 (12/24 h, CAP_SEL, CLKOUT) are left exactly as they are. Non-POC
// builds return false.
bool writeRtc(const DateTime& v, uint8_t weekday);

bool formatIso8601(const DateTime& value, char* out, size_t outSize);

}  // namespace pocHardware

#endif  // POC_HARDWARE_H
