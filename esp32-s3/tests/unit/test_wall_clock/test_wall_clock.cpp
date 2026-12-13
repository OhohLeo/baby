#include <Arduino.h>
#include <Preferences.h>
#include <unity.h>

#include "ClockCodec.h"
#include "Config.h"
#include "PocHardware.h"
#include "WallClock.h"

// The boot-seeding decision table (esp32_spec.md §4.4) and the runtime set /
// now / persist behaviour. Contract rules under test: an oscillator-stopped
// RTC means UNKNOWN; a time no app ever handed over is UNKNOWN; an invalid set
// changes nothing (contracts/http/openapi.yaml POST /clock 400, gatt-profile
// SET_CLOCK silent rejection); the device never reports a time it does not
// know.

namespace {

using pocHardware::RtcRead;
using wallClock::SeedInput;
using wallClock::SeedResult;
using wallClock::SeedSource;

constexpr uint32_t kRtcUtc = 1765625400;     // what the crystal says
constexpr uint32_t kSystemUtc = 1765625300;  // what the RC-clocked system time drifted to

SeedInput poc(RtcRead rtc) {
    SeedInput in{};
    in.hasRtc = true;
    in.rtc = rtc;
    in.rtcUtc = rtc == RtcRead::Ok ? kRtcUtc : 0;
    in.nvsHasOffset = true;
    in.nvsOffset = 60;
    in.retainedKnown = true;
    in.retainedOffset = 60;
    in.systemUtc = kSystemUtc;
    return in;
}

SeedInput dev(bool retainedKnown, uint32_t systemUtc) {
    SeedInput in{};
    in.hasRtc = false;
    in.rtc = RtcRead::BusError;
    in.retainedKnown = retainedKnown;
    in.retainedOffset = -300;
    in.systemUtc = systemUtc;
    return in;
}

void assertSource(SeedSource want, const SeedResult& r, const char* why) {
    TEST_ASSERT_EQUAL_MESSAGE(static_cast<int>(want), static_cast<int>(r.source), why);
}

void clearNvs() {
    Preferences prefs;
    if (prefs.begin(cfg::CLOCK_NVS_NAMESPACE, false)) {
        prefs.clear();
        prefs.end();
    }
}

}  // namespace

// --- Boot seeding, board without an RTC ------------------------------------

void testDevKeepsRetainedTimeAcrossDeepSleep() {
    const SeedResult r = wallClock::decideSeed(dev(true, kSystemUtc));
    assertSource(SeedSource::Retained, r, "retained");
    TEST_ASSERT_EQUAL_UINT32(kSystemUtc, r.utc);
    TEST_ASSERT_EQUAL_INT16(-300, r.offset);
}

void testDevPowerOnIsUnknown() {
    assertSource(SeedSource::Unknown, wallClock::decideSeed(dev(false, kSystemUtc)),
                 "never set since power-on");
    // RTC memory claims known but the RTC timer restarted from 0 (power-on /
    // brown-out): the time is not believed.
    assertSource(SeedSource::Unknown, wallClock::decideSeed(dev(true, 0)), "timer reset");
    assertSource(SeedSource::Unknown, wallClock::decideSeed(dev(true, cfg::CLOCK_UTC_MIN - 1)),
                 "below window");
    assertSource(SeedSource::Unknown, wallClock::decideSeed(dev(true, cfg::CLOCK_UTC_MAX + 1)),
                 "above window");
    SeedInput badOffset = dev(true, kSystemUtc);
    badOffset.retainedOffset = 61;
    assertSource(SeedSource::Unknown, wallClock::decideSeed(badOffset), "corrupt offset");
}

// --- Boot seeding, battery-backed RTC (Waveshare POC) ----------------------

void testPocSeedsFromRtcOverRetainedTime() {
    const SeedResult r = wallClock::decideSeed(poc(RtcRead::Ok));
    assertSource(SeedSource::Rtc, r, "crystal wins");
    TEST_ASSERT_EQUAL_UINT32(kRtcUtc, r.utc);
    TEST_ASSERT_EQUAL_INT16(60, r.offset);
    // Also after a full power-off, when nothing was retained.
    SeedInput cold = poc(RtcRead::Ok);
    cold.retainedKnown = false;
    cold.systemUtc = 0;
    assertSource(SeedSource::Rtc, wallClock::decideSeed(cold), "power-off survival");
}

// VL / OS set: "oscillator stopped => unknown", even though RTC memory and the
// retained system time both say otherwise.
void testPocOscillatorStoppedIsUnknown() {
    assertSource(SeedSource::Unknown, wallClock::decideSeed(poc(RtcRead::Stopped)), "OS set");
    assertSource(SeedSource::Unknown, wallClock::decideSeed(poc(RtcRead::Invalid)), "bad BCD");
}

// An I2C failure is not an oscillator stop: it says nothing about the time, so
// the time retained across deep sleep stands — and without one, unknown.
void testPocI2cFailureKeepsRetainedTime() {
    const SeedResult r = wallClock::decideSeed(poc(RtcRead::BusError));
    assertSource(SeedSource::Retained, r, "bus error, retained");
    TEST_ASSERT_EQUAL_UINT32(kSystemUtc, r.utc);
    TEST_ASSERT_EQUAL_INT16(60, r.offset);

    SeedInput cold = poc(RtcRead::BusError);
    cold.retainedKnown = false;
    assertSource(SeedSource::Unknown, wallClock::decideSeed(cold), "bus error, nothing retained");
    SeedInput reset = poc(RtcRead::BusError);
    reset.systemUtc = 0;
    assertSource(SeedSource::Unknown, wallClock::decideSeed(reset), "bus error, timer reset");
}

// A factory-set (or never-set) RTC reads VL-clear but no app ever handed a time
// over: no NVS offset, so set=false (ClockState requires utc_offset when set).
void testPocRtcNeverSetByAnAppIsUnknown() {
    SeedInput in = poc(RtcRead::Ok);
    in.nvsHasOffset = false;
    assertSource(SeedSource::Unknown, wallClock::decideSeed(in), "no NVS offset");
    in.nvsHasOffset = true;
    in.nvsOffset = 845;  // corrupt NVS
    assertSource(SeedSource::Unknown, wallClock::decideSeed(in), "invalid NVS offset");
}

void testPocImplausibleRtcIsUnknown() {
    const uint32_t bad[] = {0, 978307200 /* 2001-01-01 */, cfg::CLOCK_UTC_MIN - 1,
                            cfg::CLOCK_UTC_MAX + 1, 2524608000U /* 2050-01-01 */};
    for (uint32_t utc : bad) {
        SeedInput in = poc(RtcRead::Ok);
        in.rtcUtc = utc;
        assertSource(SeedSource::Unknown, wallClock::decideSeed(in), "implausible RTC");
    }
    SeedInput edge = poc(RtcRead::Ok);
    edge.rtcUtc = cfg::CLOCK_UTC_MIN;
    assertSource(SeedSource::Rtc, wallClock::decideSeed(edge), "lower edge");
    edge.rtcUtc = cfg::CLOCK_UTC_MAX;
    assertSource(SeedSource::Rtc, wallClock::decideSeed(edge), "upper edge");
}

// --- Runtime set / now ------------------------------------------------------

void testSetRejectsAndLeavesClockUnchanged() {
    TEST_ASSERT_TRUE(wallClock::set(kRtcUtc, 60));
    const struct {
        uint32_t utc;
        int16_t off;
    } bad[] = {{cfg::CLOCK_UTC_MIN - 1, 0},
               {cfg::CLOCK_UTC_MAX + 1, 0},
               {0, 0},
               {kRtcUtc, -735},
               {kRtcUtc, 855},
               {kRtcUtc, 61},
               {kRtcUtc, -721},
               {kRtcUtc, 841}};
    for (const auto& b : bad) {
        TEST_ASSERT_FALSE(wallClock::set(b.utc, b.off));
        const wallClock::State st = wallClock::now();
        TEST_ASSERT_TRUE(st.known);
        TEST_ASSERT_EQUAL_INT16(60, st.offset);
        TEST_ASSERT_UINT32_WITHIN(2, kRtcUtc, st.utc);
    }
}

void testSetAdoptsUnconditionally() {
    TEST_ASSERT_TRUE(wallClock::set(kRtcUtc, 60));
    // The phone is the authority: a later set wins even if it goes backwards.
    TEST_ASSERT_TRUE(wallClock::set(cfg::CLOCK_UTC_MIN, -720));
    wallClock::State st = wallClock::now();
    TEST_ASSERT_TRUE(st.known);
    TEST_ASSERT_UINT32_WITHIN(2, cfg::CLOCK_UTC_MIN, st.utc);
    TEST_ASSERT_EQUAL_INT16(-720, st.offset);
    TEST_ASSERT_TRUE(wallClock::set(cfg::CLOCK_UTC_MAX - 10, 840));
    st = wallClock::now();
    TEST_ASSERT_TRUE(st.known);
    TEST_ASSERT_UINT32_WITHIN(2, cfg::CLOCK_UTC_MAX - 10, st.utc);
    TEST_ASSERT_EQUAL_INT16(840, st.offset);
}

// tick() persists the offset (the POC's "set by an app" marker); a set that
// does not change it must not rewrite NVS.
void testTickPersistsOffsetOnlyOnChange() {
    clearNvs();
    wallClock::initAtBoot();  // reloads the (now empty) NVS cache
    TEST_ASSERT_TRUE(wallClock::set(kRtcUtc, 330));
    wallClock::tick();
    Preferences prefs;
    TEST_ASSERT_TRUE(prefs.begin(cfg::CLOCK_NVS_NAMESPACE, true));
    TEST_ASSERT_TRUE(prefs.isKey(cfg::CLOCK_NVS_KEY_OFFSET));
    TEST_ASSERT_EQUAL_INT16(330, prefs.getShort(cfg::CLOCK_NVS_KEY_OFFSET, 0));
    prefs.end();
#if defined(WALLCLOCK_HOST_HARNESS)
    const int writes = g_nvsWrites;
    TEST_ASSERT_TRUE(wallClock::set(kRtcUtc + 100, 330));
    wallClock::tick();
    TEST_ASSERT_EQUAL_INT(writes, g_nvsWrites);
    wallClock::tick();  // nothing pending
    TEST_ASSERT_EQUAL_INT(writes, g_nvsWrites);
    TEST_ASSERT_TRUE(wallClock::set(kRtcUtc, -300));
    wallClock::flush();
    TEST_ASSERT_EQUAL_INT(writes + 1, g_nvsWrites);
#endif
}

// A software reset / deep-sleep wake re-runs initAtBoot(): the set time and its
// offset survive on a board without an RTC.
void testInitAtBootKeepsATimeSetEarlier() {
    TEST_ASSERT_TRUE(wallClock::set(kRtcUtc, 60));
    wallClock::initAtBoot();
    const wallClock::State st = wallClock::now();
#if defined(BOARD_WAVESHARE_POC)
    TEST_MESSAGE("POC: seeding is governed by the RTC; covered by the bleak witness");
#else
    TEST_ASSERT_TRUE(st.known);
    TEST_ASSERT_UINT32_WITHIN(2, kRtcUtc, st.utc);
    TEST_ASSERT_EQUAL_INT16(60, st.offset);
#endif
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    while (!Serial) delay(10);
    delay(1000);

    UNITY_BEGIN();
    RUN_TEST(testDevKeepsRetainedTimeAcrossDeepSleep);
    RUN_TEST(testDevPowerOnIsUnknown);
    RUN_TEST(testPocSeedsFromRtcOverRetainedTime);
    RUN_TEST(testPocOscillatorStoppedIsUnknown);
    RUN_TEST(testPocI2cFailureKeepsRetainedTime);
    RUN_TEST(testPocRtcNeverSetByAnAppIsUnknown);
    RUN_TEST(testPocImplausibleRtcIsUnknown);
    RUN_TEST(testSetRejectsAndLeavesClockUnchanged);
    RUN_TEST(testSetAdoptsUnconditionally);
    RUN_TEST(testTickPersistsOffsetOnlyOnChange);
    RUN_TEST(testInitAtBootKeepsATimeSetEarlier);
    UNITY_END();
}

void loop() { delay(1000); }
