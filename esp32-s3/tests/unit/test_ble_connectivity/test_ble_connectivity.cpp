#include <Arduino.h>
#include <unity.h>
#include "BleCommandParser.h"
#include "BleConnectivity.h"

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
    UNITY_END();
}

void loop() {
    delay(1000);
}
