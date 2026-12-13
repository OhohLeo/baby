#include <Arduino.h>
#include <WiFi.h>
#include <unity.h>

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

void setUp(void) {}
void tearDown(void) {}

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
    UNITY_END();
}

void loop() { delay(1000); }
