#include <Arduino.h>
#include <unity.h>
#include "BleCommandParser.h"
#include "BleConnectivity.h"
#include "Config.h"

#include <cstddef>
#include <cstring>

void testParseProvCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("PROV:MyWiFi,password123");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::PROV, cmd.type);
    TEST_ASSERT_EQUAL_STRING("MyWiFi", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("password123", cmd.password.c_str());
}

void testParseProvCommandWithSpecialChars() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("PROV:Network-5G,p@ss!word");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::PROV, cmd.type);
    TEST_ASSERT_EQUAL_STRING("Network-5G", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("p@ss!word", cmd.password.c_str());
}

void testParseStartSoftAPCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("START_SOFTAP");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::START_SOFTAP, cmd.type);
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

void testParseUnknownCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("UNKNOWN_CMD");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
}

void testParseMalformedProvCommand() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("PROV:");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::PROV, cmd.type);
    TEST_ASSERT_EQUAL_STRING("", cmd.ssid.c_str());
    TEST_ASSERT_EQUAL_STRING("", cmd.password.c_str());
}

void testParseEmptyString() {
    bleCommandParser::ParsedCommand cmd = bleCommandParser::parse("");
    TEST_ASSERT_EQUAL(bleCommandParser::CommandType::UNKNOWN, cmd.type);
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
    bleConnectivity::resetLogStreamingForTest();
    bleConnectivity::setNegotiatedMtuForTest(cfg::BLE_MTU_TARGET);
    TEST_ASSERT_FALSE(bleConnectivity::isLogStreaming());
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleConnectivity::isLogStreaming());
}

void testLogControlDecodeStartStop() {
    bleConnectivity::resetLogStreamingForTest();
    bleConnectivity::setNegotiatedMtuForTest(cfg::BLE_MTU_TARGET);

    TEST_ASSERT_FALSE(bleConnectivity::isLogStreaming());
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleConnectivity::isLogStreaming());
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_STOP);
    TEST_ASSERT_FALSE(bleConnectivity::isLogStreaming());
}

void testLogControlIdempotentStartWhileStreaming() {
    startStreamingForTest();
    // 2nd START while streaming: idempotent no-op (no cursor reset observable)
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleConnectivity::isLogStreaming());
    // Still streaming after the dup; a STOP toggles it off cleanly.
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_STOP);
    TEST_ASSERT_FALSE(bleConnectivity::isLogStreaming());
}

void testLogControlIdempotentStopWhileIdle() {
    bleConnectivity::resetLogStreamingForTest();
    TEST_ASSERT_FALSE(bleConnectivity::isLogStreaming());
    // STOP while idle: idempotent no-op.
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_STOP);
    TEST_ASSERT_FALSE(bleConnectivity::isLogStreaming());
}

void testLogControlUnknownOpcodeIgnored() {
    startStreamingForTest();
    // An unknown opcode (0x02..0xFF) is logged WARNING and ignored — state
    // stays streaming-on. Covers mid-range 0x42 and boundary 0xFF.
    bleConnectivity::onLogControlWrite(0x42);
    TEST_ASSERT_TRUE(bleConnectivity::isLogStreaming());
    bleConnectivity::onLogControlWrite(0xFF);
    TEST_ASSERT_TRUE(bleConnectivity::isLogStreaming());
    // 0x00 — legitimate STOP — flips state; sanity that we did not lose the
    // path between the unknown-opcode branches.
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_STOP);
    TEST_ASSERT_FALSE(bleConnectivity::isLogStreaming());
}

void testLogControlRefuseBelowMtu256() {
    bleConnectivity::resetLogStreamingForTest();
    // MTU floor per contracts/ble/gatt-profile.yaml service-level comment:
    // device REFUSES to start streaming if negotiated MTU < 256.
    bleConnectivity::setNegotiatedMtuForTest(200);
    TEST_ASSERT_EQUAL(200, bleConnectivity::getNegotiatedMtuForTest());
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_FALSE(bleConnectivity::isLogStreaming());  // refused.

    // And the floor is exclusive: setting exactly 256 still allows streaming —
    // the guard is `< 256`, not `<= 256`.
    bleConnectivity::setNegotiatedMtuForTest(cfg::BLE_MTU_MIN_STREAMING);
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleConnectivity::isLogStreaming());
}

void testLogRingBufferEnqueueDropOldest() {
    bleConnectivity::resetLogStreamingForTest();
    bleConnectivity::setNegotiatedMtuForTest(cfg::BLE_MTU_TARGET);
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleConnectivity::isLogStreaming());

    // Each enqueue is 100 bytes; free ring at empty = 4095 B. After ~41 calls
    // the buffer (~4095 bytes) overflows and the drop-oldest eviction advances
    // the tail, incrementing the dropped counter at least once.
    char payload[100];
    memset(payload, 'x', sizeof(payload));
    for (size_t i = 0; i < 50; ++i) {
        bleConnectivity::logStreamingEnqueue(payload, sizeof(payload));
    }
    TEST_ASSERT_GREATER_THAN(0u, bleConnectivity::getDroppedLinesForTest());
}

void testLogStreamTruncateNewlineCap() {
    bleConnectivity::resetLogStreamingForTest();
    bleConnectivity::setNegotiatedMtuForTest(cfg::BLE_MTU_TARGET);  // 512
    bleConnectivity::onLogControlWrite(cfg::BLE_LOG_OPCODE_START);
    TEST_ASSERT_TRUE(bleConnectivity::isLogStreaming());

    // Enqueue a single 800-byte content line + trailing '\n' — well over the
    // contract cap of `min(MTU, 512) - 3` = 509 bytes total.
    char bigLine[801];
    memset(bigLine, 'x', 800);
    bigLine[800] = '\n';
    bleConnectivity::logStreamingEnqueue(bigLine, sizeof(bigLine));

    char out[600];
    std::memset(out, 0, sizeof(out));
    size_t written = 0;
    bool ok = bleConnectivity::drainOneLogLineForTest(out, sizeof(out), &written);
    TEST_ASSERT_TRUE(ok);
    // Cap = min(MTU, 512) - 3 = 512 - 3 = 509 bytes.
    TEST_ASSERT_EQUAL(509, static_cast<int>(written));
    TEST_ASSERT_EQUAL('\n', out[written - 1]);
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    delay(2000);

    UNITY_BEGIN();
    RUN_TEST(testParseProvCommand);
    RUN_TEST(testParseProvCommandWithSpecialChars);
    RUN_TEST(testParseStartSoftAPCommand);
    RUN_TEST(testParseHotspotCommand);
    RUN_TEST(testParseTransferCompleteCommand);
    RUN_TEST(testParseUnknownCommand);
    RUN_TEST(testParseMalformedProvCommand);
    RUN_TEST(testParseEmptyString);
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
    RUN_TEST(testLogStreamTruncateNewlineCap);
    UNITY_END();
}

void loop() {
    delay(1000);
}
