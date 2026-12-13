#include <Arduino.h>
#include <unity.h>

#include <array>
#include <cstring>

#include "Config.h"
#include "EventBus.h"

namespace {

// Captured sink state. The typed sinks are plain function pointers, so the
// captures have to be file-static rather than lambdas with state.
String g_lastToken;
int g_tokenCalls = 0;
String g_lastJson;
int g_jsonCalls = 0;
bool g_lastPhotoOk = false;
uint32_t g_lastPhotoId = 0;
int g_photoCalls = 0;

void captureToken(const String& token) {
    g_lastToken = token;
    ++g_tokenCalls;
}

void captureJson(const char* json, size_t len) {
    g_lastJson = String(json).substring(0, len);
    ++g_jsonCalls;
}

void capturePhoto(bool ok, uint32_t id) {
    g_lastPhotoOk = ok;
    g_lastPhotoId = id;
    ++g_photoCalls;
}

uint64_t fakeStorageFree() { return 14889779200ULL; }

void resetCaptures() {
    g_lastToken = "";
    g_tokenCalls = 0;
    g_lastJson = "";
    g_jsonCalls = 0;
    g_lastPhotoOk = false;
    g_lastPhotoId = 0;
    g_photoCalls = 0;
}

void wireBoth() {
    resetCaptures();
    eventBus::setBleSink(captureToken, capturePhoto);
    eventBus::setSseSink(captureJson);
}

bool jsonHas(const String& json, const char* fragment) { return json.indexOf(fragment) >= 0; }

}  // namespace

// --- Encoding: the token IS the contract ----------------------------------
//
// These assertions pin contracts/http/openapi.yaml `StatusEvent` against
// contracts/ble/gatt-profile.yaml's token vocabulary. The whole parity claim
// rests on `token` round-tripping verbatim, so a change that breaks it must
// fail the build rather than silently desynchronise the two transports.

void testBareTokenEncodesNullValue() {
    std::array<char, 256> out{};
    const size_t len = eventBus::renderEvent(out.data(), out.size(), "WIFI_FAILED", 0, false);
    TEST_ASSERT_GREATER_THAN(0, len);
    const String json(out.data());
    TEST_ASSERT_TRUE(jsonHas(json, "\"event\":\"WIFI_FAILED\""));
    TEST_ASSERT_TRUE(jsonHas(json, "\"value\":null"));
    TEST_ASSERT_TRUE(jsonHas(json, "\"token\":\"WIFI_FAILED\""));
    TEST_ASSERT_TRUE(jsonHas(json, "\"timestamp\":"));
}

void testArgumentTokenSplitsOnFirstColon() {
    std::array<char, 256> out{};
    const size_t len =
        eventBus::renderEvent(out.data(), out.size(), "TRANSPORT:wifi_sta", 0, false);
    TEST_ASSERT_GREATER_THAN(0, len);
    const String json(out.data());
    TEST_ASSERT_TRUE(jsonHas(json, "\"event\":\"TRANSPORT\""));
    TEST_ASSERT_TRUE(jsonHas(json, "\"value\":\"wifi_sta\""));
    TEST_ASSERT_TRUE(jsonHas(json, "\"token\":\"TRANSPORT:wifi_sta\""));
}

// A Wi-Fi password may contain ':' and an SSID may not — the FIRST-colon rule
// is what makes that asymmetry work. If this ever splits on the last colon,
// every password containing one silently truncates.
void testOnlyTheFirstColonSplits() {
    std::array<char, 256> out{};
    eventBus::renderEvent(out.data(), out.size(), "WIFI_READY:192.168.1.5:8080", 0, false);
    const String json(out.data());
    TEST_ASSERT_TRUE(jsonHas(json, "\"event\":\"WIFI_READY\""));
    TEST_ASSERT_TRUE(jsonHas(json, "\"value\":\"192.168.1.5:8080\""));
}

// NETWORKS: carries user-controlled SSIDs straight off the air. A quote or a
// backslash in one must not be able to break out of the JSON string — this is
// the only place in the event path that touches hostile bytes.
void testHostileSsidIsEscaped() {
    std::array<char, 512> out{};
    const size_t len =
        eventBus::renderEvent(out.data(), out.size(), "NETWORKS:Bob\"s \\ Net,Other", 0, false);
    TEST_ASSERT_GREATER_THAN(0, len);
    const String json(out.data());
    TEST_ASSERT_TRUE(jsonHas(json, "Bob\\\"s \\\\ Net,Other"));
    // The escaped payload must not have introduced a bare quote that would
    // terminate the value early.
    TEST_ASSERT_TRUE(jsonHas(json, "\"event\":\"NETWORKS\""));
}

// A CAM: body is comma/equals separated and must reach the app untouched — the
// app splits it itself, exactly as it does over BLE.
void testCsvValueIsNotFurtherParsed() {
    std::array<char, 512> out{};
    eventBus::renderEvent(out.data(), out.size(),
                          "CAM:light_frequency=hz50,exposure_bias=0,orientation=normal", 0, false);
    const String json(out.data());
    TEST_ASSERT_TRUE(
        jsonHas(json, "\"value\":\"light_frequency=hz50,exposure_bias=0,orientation=normal\""));
}

void testStorageFreeOnlyWhenRequested() {
    std::array<char, 256> out{};
    eventBus::renderEvent(out.data(), out.size(), "PONG", 0, false);
    TEST_ASSERT_FALSE(jsonHas(String(out.data()), "storage_free"));

    std::array<char, 256> withFree{};
    eventBus::renderEvent(withFree.data(), withFree.size(), "PONG", 4096, true);
    TEST_ASSERT_TRUE(jsonHas(String(withFree.data()), "\"storage_free\":4096"));
}

void testUndersizedBufferYieldsZero() {
    std::array<char, 8> tiny{};
    TEST_ASSERT_EQUAL_size_t(
        0, eventBus::renderEvent(tiny.data(), tiny.size(), "TRANSPORT:ble", 0, false));
}

// CLOCK:<csv> rides the same split as CAM:<csv>: event `CLOCK`, the csv
// verbatim as `value`, never parsed further (gatt-profile.yaml CLOCK:<csv>).
void testClockTokenProjection() {
    wireBoth();
    eventBus::publishClock("set=1,utc=1765625400,utc_offset=60");
    TEST_ASSERT_EQUAL_INT(1, g_tokenCalls);
    TEST_ASSERT_EQUAL_STRING("CLOCK:set=1,utc=1765625400,utc_offset=60", g_lastToken.c_str());
    TEST_ASSERT_EQUAL_INT(1, g_jsonCalls);
    TEST_ASSERT_TRUE(jsonHas(g_lastJson, "\"event\":\"CLOCK\""));
    TEST_ASSERT_TRUE(jsonHas(g_lastJson, "\"value\":\"set=1,utc=1765625400,utc_offset=60\""));
    TEST_ASSERT_TRUE(jsonHas(g_lastJson, "\"token\":\"CLOCK:set=1,utc=1765625400,utc_offset=60\""));

    eventBus::publishClock("set=0");
    TEST_ASSERT_EQUAL_STRING("CLOCK:set=0", g_lastToken.c_str());
    TEST_ASSERT_TRUE(jsonHas(g_lastJson, "\"value\":\"set=0\""));
}

// --- Fan-out --------------------------------------------------------------

void testPublishReachesBothSinks() {
    wireBoth();
    eventBus::publishTransport("wifi_sta");
    TEST_ASSERT_EQUAL_INT(1, g_tokenCalls);
    TEST_ASSERT_EQUAL_STRING("TRANSPORT:wifi_sta", g_lastToken.c_str());
    TEST_ASSERT_EQUAL_INT(1, g_jsonCalls);
    TEST_ASSERT_TRUE(jsonHas(g_lastJson, "\"token\":\"TRANSPORT:wifi_sta\""));
}

// With no sinks registered every publish must be a silent no-op. This is the
// BLE-only state (no SSE sink) and the pre-init state (neither), and it is
// reached on every boot before the transports come up.
void testNoSinksIsANoOp() {
    resetCaptures();
    eventBus::clearSinks();
    eventBus::publishGoingToSleep();
    eventBus::publishPhotoResult(true, 42);
    TEST_ASSERT_EQUAL_INT(0, g_tokenCalls);
    TEST_ASSERT_EQUAL_INT(0, g_jsonCalls);
    TEST_ASSERT_EQUAL_INT(0, g_photoCalls);
}

void testBleOnlyStillNotifies() {
    resetCaptures();
    eventBus::clearSinks();
    eventBus::setBleSink(captureToken, capturePhoto);
    eventBus::publishWifiFailed();
    TEST_ASSERT_EQUAL_INT(1, g_tokenCalls);
    TEST_ASSERT_EQUAL_INT(0, g_jsonCalls);
}

// The photo seam must delegate to the BLE sink VERBATIM rather than going
// through publish(): notifyPhotoResult does its subscribed-check and its notify
// under one NotifyGate, and splitting that is a cross-core use-after-free.
// Asserting the token sink is NOT called is what pins that.
void testPhotoResultUsesTheDedicatedSeam() {
    wireBoth();
    eventBus::publishPhotoResult(true, 42);
    TEST_ASSERT_EQUAL_INT(1, g_photoCalls);
    TEST_ASSERT_TRUE(g_lastPhotoOk);
    TEST_ASSERT_EQUAL_UINT32(42, g_lastPhotoId);
    TEST_ASSERT_EQUAL_INT(0, g_tokenCalls);  // NOT routed through publish()
    TEST_ASSERT_EQUAL_INT(1, g_jsonCalls);
    TEST_ASSERT_TRUE(jsonHas(g_lastJson, "\"token\":\"PHOTO:42\""));
    TEST_ASSERT_TRUE(jsonHas(g_lastJson, "\"value\":\"42\""));
}

void testPhotoFailedIsBare() {
    wireBoth();
    eventBus::publishPhotoResult(false, 0);
    TEST_ASSERT_EQUAL_INT(1, g_photoCalls);
    TEST_ASSERT_FALSE(g_lastPhotoOk);
    TEST_ASSERT_TRUE(jsonHas(g_lastJson, "\"token\":\"PHOTO_FAILED\""));
    TEST_ASSERT_TRUE(jsonHas(g_lastJson, "\"value\":null"));
}

// The snapshot is what a newly attached SSE listener gets in place of the
// CONNECTED:/WIFI_READY:/TRANSPORT: events it structurally cannot observe.
void testSnapshotCarriesTransportAndStorage() {
    eventBus::setStorageFreeProvider(fakeStorageFree);
    std::array<char, 256> out{};
    const size_t len = eventBus::renderSnapshot(out.data(), out.size(), "wifi_sta");
    TEST_ASSERT_GREATER_THAN(0, len);
    const String json(out.data());
    TEST_ASSERT_TRUE(jsonHas(json, "\"token\":\"TRANSPORT:wifi_sta\""));
    TEST_ASSERT_TRUE(jsonHas(json, "\"storage_free\":14889779200"));
    eventBus::setStorageFreeProvider(nullptr);
}

// Absent provider means the field is omitted, which the contract defines as
// "unchanged" — not zero, which would read as a full card.
void testSnapshotOmitsStorageWithoutProvider() {
    eventBus::setStorageFreeProvider(nullptr);
    std::array<char, 256> out{};
    eventBus::renderSnapshot(out.data(), out.size(), "ble");
    const String json(out.data());
    TEST_ASSERT_TRUE(jsonHas(json, "\"token\":\"TRANSPORT:ble\""));
    TEST_ASSERT_FALSE(jsonHas(json, "storage_free"));
}

void setUp(void) {}
void tearDown(void) {}

void testBatteryEventPreservesToken() {
    char json[256];
    TEST_ASSERT_GREATER_THAN(
        0, eventBus::renderEvent(json, sizeof(json), "BATTERY:3920,72,C", 0, false));
    TEST_ASSERT_NOT_NULL(strstr(json, "\"token\":\"BATTERY:3920,72,C\""));
}

void setup() {
    Serial.begin(115200);
    while (!Serial) delay(10);
    delay(1000);

    UNITY_BEGIN();
    RUN_TEST(testBatteryEventPreservesToken);
    RUN_TEST(testBareTokenEncodesNullValue);
    RUN_TEST(testArgumentTokenSplitsOnFirstColon);
    RUN_TEST(testOnlyTheFirstColonSplits);
    RUN_TEST(testHostileSsidIsEscaped);
    RUN_TEST(testCsvValueIsNotFurtherParsed);
    RUN_TEST(testStorageFreeOnlyWhenRequested);
    RUN_TEST(testUndersizedBufferYieldsZero);
    RUN_TEST(testPublishReachesBothSinks);
    RUN_TEST(testNoSinksIsANoOp);
    RUN_TEST(testBleOnlyStillNotifies);
    RUN_TEST(testPhotoResultUsesTheDedicatedSeam);
    RUN_TEST(testPhotoFailedIsBare);
    RUN_TEST(testSnapshotCarriesTransportAndStorage);
    RUN_TEST(testSnapshotOmitsStorageWithoutProvider);
    RUN_TEST(testClockTokenProjection);
    UNITY_END();
}

void loop() { delay(1000); }
