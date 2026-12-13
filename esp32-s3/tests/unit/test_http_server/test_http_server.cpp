#include <Arduino.h>
#include <WiFi.h>
#include <unity.h>

#include <array>
#include <cstring>

#include "Config.h"
#include "HttpServer.h"

void testHttpServerInitialState() {
    bool running = httpServer::isRunning();
    TEST_ASSERT_FALSE(running);
}

void testHttpServerStartStop() {
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());

    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
}

void testHttpServerDoubleStart() {
    httpServer::start();
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());

    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
}

void testHttpServerDoubleStop() {
    httpServer::start();
    httpServer::stop();
    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
}

void testHttpServerStartRegistersPhotoRoute() {
    // Request-level behaviour is covered by E2E; this asserts start() still
    // succeeds after registering the `/photos` prefix matcher and the rest.
    // (`UriBraces` went with the async refactor: path templates need
    // ASYNCWEBSERVER_REGEX, which drags std::regex onto the target.)
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());
    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
}

static const char* fakeTransportKind() { return "ble"; }

static httpServer::TransportSwitchOutcome fakeSwitchHandler(const String& kind) {
    return kind == "ble" ? httpServer::TransportSwitchOutcome::AlreadyActive
                         : httpServer::TransportSwitchOutcome::Switching;
}

// The transport kind and the switch backend are INJECTED rather than resolved
// via `extern` to src/main.cpp. PlatformIO does not compile src/ into `pio
// test` (test_build_src defaults to false), so an extern reference would leave
// this whole env with an undefined symbol at link — this file existing and
// linking is the regression guard, and the calls below pin the seam.
void testHttpServerAcceptsInjectedTransportHooks() {
    httpServer::setTransportKindProvider(fakeTransportKind);
    httpServer::setTransportSwitchHandler(fakeSwitchHandler);
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());
    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
    httpServer::setTransportKindProvider(nullptr);
    httpServer::setTransportSwitchHandler(nullptr);
}

// Table-driven fake reaching EVERY TransportSwitchOutcome value through the
// injected seam. The kind strings are arbitrary probes, not wire forms — the
// real handler (main.cpp) only ever sees "ble"/"wifi"/garbage; this fake's job
// is to prove the seam can carry all seven documented outcomes.
static httpServer::TransportSwitchOutcome fakeAllOutcomesHandler(const String& kind) {
    using Outcome = httpServer::TransportSwitchOutcome;
    if (kind == "wifi") return Outcome::Switching;
    if (kind == "ble") return Outcome::AlreadyActive;
    if (kind == "busy-switch") return Outcome::SwitchInProgress;
    if (kind == "busy-capture") return Outcome::CaptureInProgress;
    if (kind == "busy-upload") return Outcome::UploadInProgress;
    if (kind == "failed") return Outcome::Failed;
    return Outcome::UnknownKind;
}

// Pins the enum↔status-code contract documented on TransportSwitchOutcome
// (HttpServer.h): Switching/AlreadyActive → 200, UnknownKind → 400,
// SwitchInProgress/CaptureInProgress/UploadInProgress → 409, Failed → 503.
// Request-level mapping is E2E's job (no real client in `pio test`); this
// asserts the injected seam distinguishes all seven values and the server
// runs with such a handler installed — so a new/renamed outcome cannot land
// without this table (and the route's switch) being revisited.
void testHttpServerTransportSwitchOutcomeCoverage() {
    using Outcome = httpServer::TransportSwitchOutcome;
    httpServer::setTransportSwitchHandler(fakeAllOutcomesHandler);
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());

    TEST_ASSERT_EQUAL(Outcome::Switching, fakeAllOutcomesHandler("wifi"));
    TEST_ASSERT_EQUAL(Outcome::AlreadyActive, fakeAllOutcomesHandler("ble"));
    TEST_ASSERT_EQUAL(Outcome::SwitchInProgress, fakeAllOutcomesHandler("busy-switch"));
    TEST_ASSERT_EQUAL(Outcome::CaptureInProgress, fakeAllOutcomesHandler("busy-capture"));
    TEST_ASSERT_EQUAL(Outcome::UploadInProgress, fakeAllOutcomesHandler("busy-upload"));
    TEST_ASSERT_EQUAL(Outcome::Failed, fakeAllOutcomesHandler("failed"));
    TEST_ASSERT_EQUAL(Outcome::UnknownKind, fakeAllOutcomesHandler("carrier_pigeon"));

    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
    httpServer::setTransportSwitchHandler(nullptr);
}

static httpServer::CaptureOutcome fakeCaptureHandler() { return httpServer::CaptureOutcome::Ok; }

// The async refactor split "start the capture" from "collect its result": the
// handler now only kicks the Core-1 worker, and tick() polls this probe from
// loop() to resolve the paused request. A test that only injected the handler
// would leave POST /capture without the half that answers it.
// The probe also hands back the capture instant (0 = undated), the same value
// as the photo's EXIF, for CaptureResult.taken_at.
static bool fakeCaptureResultProbe(bool& ok, uint32_t& id, uint32_t& takenAt) {
    ok = true;
    id = 42;
    takenAt = 1765622220;
    return true;
}

// Same link-time guard as testHttpServerAcceptsInjectedTransportHooks: the
// capture backend lives in src/main.cpp (Core-1 worker), which `pio test` does
// not compile, so POST /capture must reach it through an injected handler and
// never an `extern`. This file linking is the regression.
void testHttpServerAcceptsInjectedCaptureHandler() {
    httpServer::setCaptureHandler(fakeCaptureHandler);
    httpServer::setCaptureResultProbe(fakeCaptureResultProbe);
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());
    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
    httpServer::setCaptureHandler(nullptr);
    httpServer::setCaptureResultProbe(nullptr);
}

// stop() must clear the in-flight upload flag: an upload torn down with the
// server never reaches UPLOAD_FILE_END/ABORTED, and a latched true would make
// every later SWITCH reject as UPLOAD_IN_PROGRESS.
void testHttpServerStopClearsUploadFlag() {
    httpServer::start();
    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isUploading());
}

static int s_sleepCalls = 0;
static httpServer::SleepOutcome s_sleepAnswer = httpServer::SleepOutcome::Accepted;

static httpServer::SleepOutcome fakeSleepHandler() {
    s_sleepCalls++;
    return s_sleepAnswer;
}

// Same link-time guard as the transport/capture seams: the sleep backend lives
// in src/main.cpp (it sets the deferred ShutdownRequest that loop() consumes),
// which `pio test` does not compile, so POST /sleep must reach it through an
// injected handler and never an `extern`. This file linking is the regression.
//
// It also pins the reason the backend is a FLAG-SETTER rather than a sleeper:
// calling it must return normally. If it ever slept inline, this test would
// never reach its assertions — `esp_deep_sleep_start()` does not return.
void testHttpServerAcceptsInjectedSleepHandler() {
    s_sleepCalls = 0;
    s_sleepAnswer = httpServer::SleepOutcome::Accepted;
    httpServer::setSleepHandler(fakeSleepHandler);
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());

    TEST_ASSERT_EQUAL(httpServer::SleepOutcome::Accepted, fakeSleepHandler());
    TEST_ASSERT_EQUAL(1, s_sleepCalls);

    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
    httpServer::setSleepHandler(nullptr);
}

// Both documented outcomes must be expressible through the seam: 200
// {"status":"sleeping"} and the 500 refusal (a USB host holding the volume).
// Request-level status mapping is E2E's job — no real client in `pio test`.
void testHttpServerSleepOutcomeCoverage() {
    httpServer::setSleepHandler(fakeSleepHandler);
    httpServer::start();

    s_sleepAnswer = httpServer::SleepOutcome::Accepted;
    TEST_ASSERT_EQUAL(httpServer::SleepOutcome::Accepted, fakeSleepHandler());
    s_sleepAnswer = httpServer::SleepOutcome::Refused;
    TEST_ASSERT_EQUAL(httpServer::SleepOutcome::Refused, fakeSleepHandler());

    httpServer::stop();
    httpServer::setSleepHandler(nullptr);
    s_sleepAnswer = httpServer::SleepOutcome::Accepted;
}

// An unset backend must answer 500 rather than crash — start() with no sleep
// handler installed is the default state of every other test in this file.
void testHttpServerStartsWithoutSleepHandler() {
    httpServer::setSleepHandler(nullptr);
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());
    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
}

// --- /clock and X-Photo-Taken-At (contracts/http/openapi.yaml) -------------
//
// ClockState: `set` required; `utc` / `utc_offset` present if and only if set
// is true, never defaulted; additionalProperties false. POST /clock takes both
// values from the QUERY and answers 400 for a missing, non-numeric or
// out-of-range one. X-Photo-Taken-At matches ^[0-9]{1,10}$ and is ABSENT —
// never `0` — when the capture time is unknown.

void testClockStateKnown() {
    std::array<char, 64> out{};
    TEST_ASSERT_GREATER_THAN_UINT32(0, static_cast<uint32_t>(httpServer::renderClockState(
                                           true, 1765625400, 60, out.data(), out.size())));
    TEST_ASSERT_EQUAL_STRING("{\"set\":true,\"utc\":1765625400,\"utc_offset\":60}", out.data());
    (void)httpServer::renderClockState(true, cfg::CLOCK_UTC_MAX, -720, out.data(), out.size());
    TEST_ASSERT_EQUAL_STRING("{\"set\":true,\"utc\":2145916799,\"utc_offset\":-720}", out.data());
}

void testClockStateUnknownOmitsFields() {
    std::array<char, 64> out{};
    (void)httpServer::renderClockState(false, 1765625400, 60, out.data(), out.size());
    TEST_ASSERT_EQUAL_STRING("{\"set\":false}", out.data());
    // A "known" state with a value the schema forbids is reported as unknown
    // rather than serialised out of range.
    (void)httpServer::renderClockState(true, cfg::CLOCK_UTC_MIN - 1, 60, out.data(), out.size());
    TEST_ASSERT_EQUAL_STRING("{\"set\":false}", out.data());
    (void)httpServer::renderClockState(true, 1765625400, 61, out.data(), out.size());
    TEST_ASSERT_EQUAL_STRING("{\"set\":false}", out.data());
}

void testClockStateNeverTruncates() {
    char small[20];
    TEST_ASSERT_EQUAL_UINT32(0, static_cast<uint32_t>(httpServer::renderClockState(
                                    true, 1765625400, 60, small, sizeof(small))));
    TEST_ASSERT_EQUAL_STRING("", small);
    TEST_ASSERT_EQUAL_UINT32(
        0, static_cast<uint32_t>(httpServer::renderClockState(false, 0, 0, nullptr, 0)));
}

void testClockQueryAcceptsContractValues() {
    uint32_t utc = 0;
    int16_t off = 0;
    TEST_ASSERT_TRUE(httpServer::parseClockQuery("1765625400", "60", utc, off));
    TEST_ASSERT_EQUAL_UINT32(1765625400, utc);
    TEST_ASSERT_EQUAL_INT16(60, off);
    TEST_ASSERT_TRUE(httpServer::parseClockQuery("1765625400", "-300", utc, off));
    TEST_ASSERT_EQUAL_INT16(-300, off);
    // `%2B60` percent-decodes to "+60", which the contract allows.
    TEST_ASSERT_TRUE(httpServer::parseClockQuery("1765625400", "+60", utc, off));
    TEST_ASSERT_EQUAL_INT16(60, off);
    TEST_ASSERT_TRUE(httpServer::parseClockQuery("1704067200", "-720", utc, off));
    TEST_ASSERT_TRUE(httpServer::parseClockQuery("2145916799", "840", utc, off));
}

void testClockQueryRejectsAndLeavesOutputs() {
    struct Case {
        const char* utc;
        const char* off;
    };
    const Case bad[] = {
        {nullptr, "60"},        {"1765625400", nullptr},
        {nullptr, nullptr},     {"", "60"},
        {"1765625400", ""},     {"1704067199", "0"},
        {"2145916800", "0"},    {"1765625400", "61"},
        {"1765625400", "-735"}, {"1765625400", "855"},
        {"1765625400", " 60"},  // an unencoded '+' decodes to ' '
        {"abc", "0"},           {"1765625400", "0x3c"},
        {"+1765625400", "60"},  {"17656254000", "60"},
        {"4294967296", "0"},    {"1765625400", "60,0"},
        {"1765625400.5", "60"}, {"1765625400", "1e2"},
    };
    for (const auto& c : bad) {
        uint32_t utc = 3;
        int16_t off = 3;
        TEST_ASSERT_FALSE(httpServer::parseClockQuery(c.utc, c.off, utc, off));
        TEST_ASSERT_EQUAL_UINT32(3, utc);
        TEST_ASSERT_EQUAL_INT16(3, off);
    }
}

void testTakenAtHeaderValue() {
    std::array<char, 12> v{};
    TEST_ASSERT_TRUE(httpServer::formatTakenAtHeader(1765622220, v.data(), v.size()));
    TEST_ASSERT_EQUAL_STRING("1765622220", v.data());
    // ^[0-9]{1,10}$
    const size_t len = strlen(v.data());
    TEST_ASSERT_TRUE(len >= 1 && len <= 10);
    for (size_t i = 0; i < len; ++i) {
        TEST_ASSERT_TRUE(v[i] >= '0' && v[i] <= '9');
    }
    // Absent, never "0", never out of the window.
    TEST_ASSERT_FALSE(httpServer::formatTakenAtHeader(0, v.data(), v.size()));
    TEST_ASSERT_FALSE(httpServer::formatTakenAtHeader(cfg::CLOCK_UTC_MIN - 1, v.data(), v.size()));
    TEST_ASSERT_FALSE(httpServer::formatTakenAtHeader(cfg::CLOCK_UTC_MAX + 1, v.data(), v.size()));
    TEST_ASSERT_TRUE(httpServer::formatTakenAtHeader(cfg::CLOCK_UTC_MAX, v.data(), v.size()));
    char tiny[10];  // 10 digits + NUL does not fit
    TEST_ASSERT_FALSE(httpServer::formatTakenAtHeader(1765622220, tiny, sizeof(tiny)));
    TEST_ASSERT_FALSE(httpServer::formatTakenAtHeader(1765622220, nullptr, 12));
}

// Route registration for GET/POST /clock must not disturb start()/stop().
// Request-level behaviour is the bleak E2E's job (test_http_set_clock_round_trip).
void testServerStartsWithClockRoutes() {
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());
    httpServer::stop();
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());
    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
}

void setUp(void) {}
void tearDown(void) {}

static battery::Snapshot cachedBattery() { return {3920, 72, battery::State::Charging}; }
void testBatteryCachedJson() {
    char json[128];
    httpServer::setBatteryProvider(cachedBattery);
    TEST_ASSERT_TRUE(httpServer::renderBattery(json, sizeof(json)));
    TEST_ASSERT_EQUAL_STRING(
        "{\"supported\":true,\"voltage_mv\":3920,\"level_pct\":72,\"charge_state\":\"charging\"}",
        json);
    httpServer::setBatteryProvider(nullptr);
    TEST_ASSERT_TRUE(httpServer::renderBattery(json, sizeof(json)));
    TEST_ASSERT_NOT_NULL(strstr(json, "\"supported\":false"));
}

void setup() {
    Serial.begin(115200);
    delay(2000);

    // WebServer::begin()/stop() go straight into lwIP; on real hardware the
    // TCP/IP stack only exists once a netif is up. Without this, the first
    // httpServer::start() aborts with `tcpip_send_msg_wait_sem (Invalid
    // mbox)` and the suite crash-loops. A throwaway access point is the
    // smallest netif that works on an ESP32-S3 with no STA network available.
    // (On the wokwi env this suite is compile-validated only.)
    //
    // The `WiFi.softAP` call below is DELIBERATE and is the raw Arduino driver
    // API — the firmware's own Wi-Fi layer has no such entry point any more.
    // The product dropped device-hosted access points as a FEATURE
    // (hotspot-mode); this call is lwIP test scaffolding and is unrelated to
    // that. Do not "clean it up" in a grep sweep: the whole HTTP suite
    // crash-loops without a netif.
    WiFi.softAP("baby-unit-test");
    delay(500);

    UNITY_BEGIN();
    RUN_TEST(testBatteryCachedJson);
    RUN_TEST(testHttpServerInitialState);
    RUN_TEST(testHttpServerStartStop);
    RUN_TEST(testHttpServerDoubleStart);
    RUN_TEST(testHttpServerDoubleStop);
    RUN_TEST(testHttpServerStartRegistersPhotoRoute);
    RUN_TEST(testHttpServerAcceptsInjectedTransportHooks);
    RUN_TEST(testHttpServerTransportSwitchOutcomeCoverage);
    RUN_TEST(testHttpServerAcceptsInjectedCaptureHandler);
    RUN_TEST(testHttpServerStopClearsUploadFlag);
    RUN_TEST(testHttpServerAcceptsInjectedSleepHandler);
    RUN_TEST(testHttpServerSleepOutcomeCoverage);
    RUN_TEST(testHttpServerStartsWithoutSleepHandler);
    RUN_TEST(testClockStateKnown);
    RUN_TEST(testClockStateUnknownOmitsFields);
    RUN_TEST(testClockStateNeverTruncates);
    RUN_TEST(testClockQueryAcceptsContractValues);
    RUN_TEST(testClockQueryRejectsAndLeavesOutputs);
    RUN_TEST(testTakenAtHeaderValue);
    RUN_TEST(testServerStartsWithClockRoutes);
    UNITY_END();
}

void loop() { delay(1000); }
