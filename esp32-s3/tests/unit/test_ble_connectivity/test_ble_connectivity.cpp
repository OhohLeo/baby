#include <Arduino.h>
#include <unity.h>

#include <cstddef>
#include <cstring>

#include "BleCommandParser.h"
#include "BleConnectivity.h"
#include "BleLogStreaming.h"
#include "ClockCodec.h"
#include "Config.h"

void testParseConnectCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("CONNECT:MyWiFi:password123");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::CONNECT, cmd.type);
    TEST_ASSERT_EQUAL_STRING("MyWiFi", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("password123", cmd.password.c_str());
}

void testParseConnectCommandWithSpecialChars() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("CONNECT:Network-5G:p@ss!word");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::CONNECT, cmd.type);
    TEST_ASSERT_EQUAL_STRING("Network-5G", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("p@ss!word", cmd.password.c_str());
}

void testParseConnectSplitsOnFirstColon() {
    // NORMATIVE (gatt-profile.yaml, CONNECT: parsing rules): split on the
    // FIRST ":" only.
    // Passwords may contain ":"; SSIDs may not.
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("CONNECT:home:pa:ss");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::CONNECT, cmd.type);
    TEST_ASSERT_EQUAL_STRING("home", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("pa:ss", cmd.password.c_str());
}

void testParseConnectNoPayload() {
    // `CONNECT:` (no payload) → CONNECT type, empty ssid, empty password.
    // Parser leaves the empty SSID intact; main.cpp rejects it before
    // touching the Wi-Fi radio (esp32_spec.md §4.5 / commit 6).
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("CONNECT:");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::CONNECT, cmd.type);
    TEST_ASSERT_EQUAL_STRING("", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("", cmd.password.c_str());
}

void testParseConnectLeadingColon() {
    // `CONNECT::pw` (idx == 0): the parser's `idx > 0` guard assigns NEITHER
    // field (see BleCommandParser.cpp — a leading colon is left as an empty
    // ssid for main.cpp's empty-SSID guard to reject with WIFI_FAILED before
    // touching the radio). The password is deliberately not preserved: the
    // command is malformed and never acted on.
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("CONNECT::pw");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::CONNECT, cmd.type);
    TEST_ASSERT_EQUAL_STRING("", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("", cmd.password.c_str());
}

void testParseStartApIsNowUnknown() {
    // START_AP was removed with the device-hosted AP (hotspot-mode feature). An
    // old app writing it must be logged and ignored, not silently accepted.
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("START_AP");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
}

void testParseScanWifiCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("SCAN_WIFI");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::SCAN_WIFI, cmd.type);
    TEST_ASSERT_EQUAL_STRING("", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("", cmd.password.c_str());
}

void testParseHotspotCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("HOTSPOT:MyHotspot,hotspot123");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::HOTSPOT, cmd.type);
    TEST_ASSERT_EQUAL_STRING("MyHotspot", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("hotspot123", cmd.password.c_str());
}

void testParseTransferCompleteCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("TRANSFER_COMPLETE");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::TRANSFER_COMPLETE, cmd.type);
    TEST_ASSERT_EQUAL_STRING("", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("", cmd.password.c_str());
}

void testParseSleepCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("SLEEP");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::SLEEP, cmd.type);
    TEST_ASSERT_EQUAL_STRING("", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("", cmd.password.c_str());
}

void testParseStatusCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("STATUS");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::STATUS, cmd.type);
}

void testPrefOpcodesRemovedFromVocabulary() {
    // GET_PREF / SET_PREF carried the provisioning_strategy connection-memory
    // preference; the vocabulary is gone with the stored credentials, so both
    // must now fall through to UNKNOWN (logged and ignored, no state change).
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN,
                      bleCommandParser::parse("GET_PREF").type);
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN,
                      bleCommandParser::parse("SET_PREF:scan_first").type);
}

void testParseSwitchBle() {
    // `SWITCH:<kind>` splits on the FIRST ':' like the other prefixed opcodes;
    // the kind string rides in `value` (exclusive-energy-modes wire form).
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("SWITCH:ble");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::SWITCH, cmd.type);
    TEST_ASSERT_EQUAL_STRING("ble", cmd.value.c_str());
}

void testParseSwitchWifi() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("SWITCH:wifi");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::SWITCH, cmd.type);
    TEST_ASSERT_EQUAL_STRING("wifi", cmd.value.c_str());
}

void testParseSwitchEmptyKindIsUnknown() {
    // `SWITCH:` (empty remainder) is malformed → UNKNOWN; device stays put.
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("SWITCH:");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
    TEST_ASSERT_EQUAL_STRING("", cmd.value.c_str());
}

void testParseSwitchUnknownKindPassesThrough() {
    // Kind VALIDATION is the handler's job (main.cpp SWITCH arm answers
    // SWITCH_FAILED:<kind> for anything but ble|wifi) — the parser passes any
    // non-empty remainder through verbatim.
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("SWITCH:foo");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::SWITCH, cmd.type);
    TEST_ASSERT_EQUAL_STRING("foo", cmd.value.c_str());
}

void testParseBareSwitchIsUnknown() {
    // No ':' → never matches the `SWITCH:` prefix; falls through to UNKNOWN.
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("SWITCH");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
}

void testParseCaptureCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("CAPTURE");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::CAPTURE, cmd.type);
    TEST_ASSERT_EQUAL_STRING("", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("", cmd.password.c_str());
    TEST_ASSERT_EQUAL_STRING("", cmd.value.c_str());
}

void testParseCaptureWithArgumentIsUnknown() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("CAPTURE:1");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
    cmd = bleCommandParser::parse("CAPTURE ");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
}

void testParseSleepExactOnly() {
    // The parser uses an exact `input == "SLEEP"` match, mirroring
    // TRANSFER_COMPLETE. Mixed case, trailing whitespace, a trailing
    // newline, and a colon-arg form all fall through to UNKNOWN.
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("sleep");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
    cmd = bleCommandParser::parse("SLEEP\n");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
    cmd = bleCommandParser::parse("SLEEP ");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
    cmd = bleCommandParser::parse("SLEEP:X");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
}

void testParseUnknownCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("UNKNOWN_CMD");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
}

void testParseMalformedConnectCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("CONNECT:");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::CONNECT, cmd.type);
    TEST_ASSERT_EQUAL_STRING("", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("", cmd.password.c_str());
}

void testParseEmptyString() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
}

// --- GET_CLOCK / SET_CLOCK (gatt-profile.yaml, rtc-photo-time) -------------
//
// The parser enforces the SHAPE only; the handler runs the remainder through
// clockCodec::parseSetClockArgs and stays silent on rejection. Both layers are
// asserted here, because "no CLOCK: notify" is the contract's only rejection
// signal and either layer letting a bad value through would break it.

void testParseGetClock() {
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::GET_CLOCK,
                      bleCommandParser::parse("GET_CLOCK").type);
}

void testGetClockIsExactMatch() {
    const char* bad[] = {"GET_CLOCK:", "GET_CLOCK:1", "GET_CLOCK ", "GET_CLOCK\n",
                         "get_clock",  "GET_CLOCKS",  " GET_CLOCK"};
    for (const char* s : bad) {
        TEST_ASSERT_EQUAL_MESSAGE(bleCommandParser::CommandType::UNKNOWN,
                                  bleCommandParser::parse(s).type, s);
    }
}

void testParseSetClockSplitsOnFirstColon() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("SET_CLOCK:1765625400,60");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::SET_CLOCK, cmd.type);
    TEST_ASSERT_EQUAL_STRING("1765625400,60", cmd.value.c_str());
    uint32_t utc = 0;
    int16_t off = 0;
    TEST_ASSERT_TRUE(clockCodec::parseSetClockArgs(cmd.value.c_str(), utc, off));
    TEST_ASSERT_EQUAL_UINT32(1765625400, utc);
    TEST_ASSERT_EQUAL_INT16(60, off);

    // A leading '+' on the offset is not required and MUST be accepted.
    cmd = bleCommandParser::parse("SET_CLOCK:1765625400,+330");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::SET_CLOCK, cmd.type);
    TEST_ASSERT_TRUE(clockCodec::parseSetClockArgs(cmd.value.c_str(), utc, off));
    TEST_ASSERT_EQUAL_INT16(330, off);
}

void testMalformedSetClockShapeIsUnknown() {
    const char* bad[] = {"SET_CLOCK",
                         "SET_CLOCK:",
                         "SET_CLOCK:1765625400",
                         "set_clock:1765625400,60",
                         "SET_CLOCK 1765625400,60",
                         "SET_CLOCK=1765625400,60"};
    for (const char* s : bad) {
        TEST_ASSERT_EQUAL_MESSAGE(bleCommandParser::CommandType::UNKNOWN,
                                  bleCommandParser::parse(s).type, s);
    }
}

// Right shape, wrong values: the parser hands them on, the codec refuses them,
// and the handler therefore emits nothing.
void testSetClockValuesRejectedByTheHandlerLayer() {
    const char* bad[] = {"SET_CLOCK:1600000000,60",     // before 2024
                         "SET_CLOCK:1704067199,0",      // MIN - 1
                         "SET_CLOCK:2145916800,0",      // MAX + 1
                         "SET_CLOCK:1765625400,61",     // not a multiple of 15
                         "SET_CLOCK:1765625400,-735",   // below -720
                         "SET_CLOCK:1765625400,855",    // above 840
                         "SET_CLOCK:abc,0",             // non-numeric
                         "SET_CLOCK:1765625400,",       // empty offset
                         "SET_CLOCK:,60",               // empty utc
                         "SET_CLOCK:1765625400,60,0",   // extra field
                         "SET_CLOCK:+1765625400,60",    // signed utc
                         "SET_CLOCK:99999999999,60",    // overflow digits
                         "SET_CLOCK:1765625400,60\n"};  // trailing newline
    for (const char* s : bad) {
        bleCommandParser::ParsedCommand cmd = bleCommandParser::parse(s);
        TEST_ASSERT_EQUAL_MESSAGE(bleCommandParser::CommandType::SET_CLOCK, cmd.type, s);
        uint32_t utc = 7;
        int16_t off = 7;
        TEST_ASSERT_FALSE_MESSAGE(clockCodec::parseSetClockArgs(cmd.value.c_str(), utc, off), s);
        TEST_ASSERT_EQUAL_UINT32(7, utc);
        TEST_ASSERT_EQUAL_INT16(7, off);
    }
}

void testPingMatchesExactCase() {
    TEST_ASSERT_TRUE(bleConnectivity::isPingPayload(std::string("PING")));
}

void testPingLowercaseIgnored() {
    TEST_ASSERT_FALSE(bleConnectivity::isPingPayload(std::string("ping")));
}

void testPingWithNewlineIgnored() {
    TEST_ASSERT_FALSE(bleConnectivity::isPingPayload(std::string("PING\n")));
}

void testPingWithTrailingSpaceIgnored() {
    TEST_ASSERT_FALSE(bleConnectivity::isPingPayload(std::string("PING ")));
}

void testMalformedCommandIgnored() {
    TEST_ASSERT_FALSE(bleConnectivity::isPingPayload(std::string("GARBAGE")));
}

void testLinkReadyFlagResetsOnDisconnect() {
    bleConnectivity::resetLinkReadyForTest();
    TEST_ASSERT_TRUE(bleConnectivity::trySetLinkReadyForTest());
    TEST_ASSERT_TRUE(bleConnectivity::isLinkReadyEmitted());
    bleConnectivity::resetLinkReadyForTest();
    TEST_ASSERT_FALSE(bleConnectivity::isLinkReadyEmitted());
    TEST_ASSERT_TRUE(bleConnectivity::trySetLinkReadyForTest());
    TEST_ASSERT_TRUE(bleConnectivity::isLinkReadyEmitted());
}

void testLinkReadyNotReEmittedOnResubscribe() {
    bleConnectivity::resetLinkReadyForTest();
    TEST_ASSERT_TRUE(bleConnectivity::trySetLinkReadyForTest());
    TEST_ASSERT_FALSE(bleConnectivity::trySetLinkReadyForTest());
}

// ---------------------------------------------------------------------------
// BLE log streaming — Log Control opcode decode, idempotency, MTU refusal,
// ring-buffer enqueue/drop-oldest + truncate+`\n` fragment cap.
// (feature.md §2 / contracts/ble/gatt-profile.yaml)
// ---------------------------------------------------------------------------

// Helper convenience: start streaming from a "fresh" reset by going through
// the real START path with a contract-passing MTU (512). Tests that probe the
// refuse-below-256 guard set their own MTU first.
static void startStreamingForTest() {
    bleLogStreaming::resetForTest();
    bleLogStreaming::setNegotiatedMtuForTest(cfg::BLE_MTU_TARGET);
    TEST_ASSERT_FALSE(bleLogStreaming::isLogStreaming());
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleLogStreaming::isLogStreaming());
}

void testLogControlDecodeStartStop() {
    bleLogStreaming::resetForTest();
    bleLogStreaming::setNegotiatedMtuForTest(cfg::BLE_MTU_TARGET);

    TEST_ASSERT_FALSE(bleLogStreaming::isLogStreaming());
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleLogStreaming::isLogStreaming());
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_STOP);
    TEST_ASSERT_FALSE(bleLogStreaming::isLogStreaming());
}

void testLogControlIdempotentStartWhileStreaming() {
    startStreamingForTest();
    // 2nd START while streaming: idempotent no-op (no cursor reset observable)
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleLogStreaming::isLogStreaming());
    // Still streaming after the dup; a STOP toggles it off cleanly.
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_STOP);
    TEST_ASSERT_FALSE(bleLogStreaming::isLogStreaming());
}

void testLogControlIdempotentStopWhileIdle() {
    bleLogStreaming::resetForTest();
    TEST_ASSERT_FALSE(bleLogStreaming::isLogStreaming());
    // STOP while idle: idempotent no-op.
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_STOP);
    TEST_ASSERT_FALSE(bleLogStreaming::isLogStreaming());
}

void testLogControlUnknownOpcodeIgnored() {
    startStreamingForTest();
    // An unknown opcode (0x02..0xFF) is logged WARNING and ignored — state
    // stays streaming-on. Covers mid-range 0x42 and boundary 0xFF.
    bleLogStreaming::onLogControlWrite(0x42);
    TEST_ASSERT_TRUE(bleLogStreaming::isLogStreaming());
    bleLogStreaming::onLogControlWrite(0xFF);
    TEST_ASSERT_TRUE(bleLogStreaming::isLogStreaming());
    // 0x00 — legitimate STOP — flips state; sanity that we did not lose the
    // path between the unknown-opcode branches.
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_STOP);
    TEST_ASSERT_FALSE(bleLogStreaming::isLogStreaming());
}

void testLogControlRefuseBelowMtu256() {
    bleLogStreaming::resetForTest();
    // MTU floor per contracts/ble/gatt-profile.yaml service-level comment:
    // device REFUSES to start streaming if negotiated MTU < 256.
    bleLogStreaming::setNegotiatedMtuForTest(200);
    TEST_ASSERT_EQUAL(200, bleLogStreaming::getNegotiatedMtuForTest());
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_FALSE(bleLogStreaming::isLogStreaming());  // refused.

    // And the floor is exclusive: setting exactly 256 still allows streaming —
    // the guard is `< 256`, not `<= 256`.
    bleLogStreaming::setNegotiatedMtuForTest(cfg::BLE_MTU_MIN_STREAMING);
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleLogStreaming::isLogStreaming());
}

void testLogRingBufferEnqueueDropOldest() {
    bleLogStreaming::resetForTest();
    bleLogStreaming::setNegotiatedMtuForTest(cfg::BLE_MTU_TARGET);
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleLogStreaming::isLogStreaming());

    // Each enqueue is 100 bytes; free ring at empty = 4095 B. After ~41 calls
    // the buffer (~4095 bytes) overflows and the drop-oldest eviction advances
    // the tail, incrementing the dropped counter at least once.
    char payload[100];
    memset(payload, 'x', sizeof(payload));
    for (size_t i = 0; i < 50; ++i) {
        bleLogStreaming::logStreamingEnqueue(payload, sizeof(payload));
    }
    TEST_ASSERT_GREATER_THAN(0u, bleLogStreaming::getDroppedLinesForTest());
}

void testLogRingBufferEvictionIsLineAligned() {
    bleLogStreaming::resetForTest();
    bleLogStreaming::setNegotiatedMtuForTest(cfg::BLE_MTU_TARGET);
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);

    // Fill past the 4096 B ring with identifiable, newline-terminated lines so
    // eviction has to run. Each line is 100 B: 'A'..'Z' repeated + '\n'.
    char line[100];
    for (size_t i = 0; i < 60; ++i) {
        memset(line, static_cast<char>('A' + (i % 26)), sizeof(line) - 1);
        line[sizeof(line) - 1] = '\n';
        bleLogStreaming::logStreamingEnqueue(line, sizeof(line));
    }
    TEST_ASSERT_GREATER_THAN(0u, bleLogStreaming::getDroppedLinesForTest());

    // Every surviving line must be whole: the contract is lossy, never corrupt
    // (gatt-profile.yaml Log Stream), so eviction may drop whole lines but must
    // never leave a headless fragment that drains as a "complete" line.
    char out[600];
    size_t written = 0;
    size_t drained = 0;
    while (bleLogStreaming::drainOneLogLineForTest(out, sizeof(out), &written)) {
        TEST_ASSERT_EQUAL(100, static_cast<int>(written));
        TEST_ASSERT_EQUAL('\n', out[written - 1]);
        // All content bytes of a whole line are the same character.
        for (size_t i = 1; i + 1 < written; ++i) {
            TEST_ASSERT_EQUAL(out[0], out[i]);
        }
        drained++;
    }
    TEST_ASSERT_GREATER_THAN(0u, drained);
}

void testLogStreamTruncateNewlineCap() {
    bleLogStreaming::resetForTest();
    bleLogStreaming::setNegotiatedMtuForTest(cfg::BLE_MTU_TARGET);  // 512
    bleLogStreaming::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleLogStreaming::isLogStreaming());

    // Enqueue a single 800-byte content line + trailing '\n' — well over the
    // contract cap of `min(MTU, 512) - 3` = 509 bytes total.
    char bigLine[801];
    memset(bigLine, 'x', 800);
    bigLine[800] = '\n';
    bleLogStreaming::logStreamingEnqueue(bigLine, sizeof(bigLine));

    char out[600];
    std::memset(out, 0, sizeof(out));
    size_t written = 0;
    bool ok = bleLogStreaming::drainOneLogLineForTest(out, sizeof(out), &written);
    TEST_ASSERT_TRUE(ok);
    // Cap = min(MTU, 512) - 3 = 512 - 3 = 509 bytes.
    TEST_ASSERT_EQUAL(509, static_cast<int>(written));
    TEST_ASSERT_EQUAL('\n', out[written - 1]);
}

void setUp(void) {}
void tearDown(void) {}

void testBatteryCommandIsExact() {
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::GET_BATTERY,
                      bleCommandParser::parse("GET_BATTERY").type);
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN,
                      bleCommandParser::parse("GET_BATTERY:1").type);
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN,
                      bleCommandParser::parse("GET_BATTERY ").type);
}

void setup() {
    Serial.begin(115200);
    delay(2000);

    UNITY_BEGIN();
    RUN_TEST(testBatteryCommandIsExact);
    RUN_TEST(testParseConnectCommand);
    RUN_TEST(testParseConnectCommandWithSpecialChars);
    RUN_TEST(testParseConnectSplitsOnFirstColon);
    RUN_TEST(testParseConnectNoPayload);
    RUN_TEST(testParseConnectLeadingColon);
    RUN_TEST(testParseStartApIsNowUnknown);
    RUN_TEST(testParseScanWifiCommand);
    RUN_TEST(testParseHotspotCommand);
    RUN_TEST(testParseTransferCompleteCommand);
    RUN_TEST(testParseSleepCommand);
    RUN_TEST(testParseStatusCommand);
    RUN_TEST(testPrefOpcodesRemovedFromVocabulary);
    RUN_TEST(testParseSwitchBle);
    RUN_TEST(testParseSwitchWifi);
    RUN_TEST(testParseSwitchEmptyKindIsUnknown);
    RUN_TEST(testParseSwitchUnknownKindPassesThrough);
    RUN_TEST(testParseBareSwitchIsUnknown);
    RUN_TEST(testParseCaptureCommand);
    RUN_TEST(testParseCaptureWithArgumentIsUnknown);
    RUN_TEST(testParseSleepExactOnly);
    RUN_TEST(testParseUnknownCommand);
    RUN_TEST(testParseMalformedConnectCommand);
    RUN_TEST(testParseEmptyString);
    RUN_TEST(testParseGetClock);
    RUN_TEST(testGetClockIsExactMatch);
    RUN_TEST(testParseSetClockSplitsOnFirstColon);
    RUN_TEST(testMalformedSetClockShapeIsUnknown);
    RUN_TEST(testSetClockValuesRejectedByTheHandlerLayer);
    RUN_TEST(testPingMatchesExactCase);
    RUN_TEST(testPingLowercaseIgnored);
    RUN_TEST(testPingWithNewlineIgnored);
    RUN_TEST(testPingWithTrailingSpaceIgnored);
    RUN_TEST(testMalformedCommandIgnored);
    RUN_TEST(testLinkReadyFlagResetsOnDisconnect);
    RUN_TEST(testLinkReadyNotReEmittedOnResubscribe);
    // BLE log streaming (Log Control + Log Stream + MTU + ring buffer)
    RUN_TEST(testLogControlDecodeStartStop);
    RUN_TEST(testLogControlIdempotentStartWhileStreaming);
    RUN_TEST(testLogControlIdempotentStopWhileIdle);
    RUN_TEST(testLogControlUnknownOpcodeIgnored);
    RUN_TEST(testLogControlRefuseBelowMtu256);
    RUN_TEST(testLogRingBufferEnqueueDropOldest);
    RUN_TEST(testLogRingBufferEvictionIsLineAligned);
    RUN_TEST(testLogStreamTruncateNewlineCap);
    UNITY_END();
}

void loop() { delay(1000); }
