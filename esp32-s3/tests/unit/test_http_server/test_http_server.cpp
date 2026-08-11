#include <Arduino.h>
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
    // succeeds after registering UriBraces("/photos/{}") and the no-id routes.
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

static httpServer::CaptureOutcome fakeCaptureHandler(uint32_t& outId) {
    outId = 42;
    return httpServer::CaptureOutcome::Ok;
}

// Same link-time guard as testHttpServerAcceptsInjectedTransportHooks: the
// capture backend lives in src/main.cpp (Core-1 worker), which `pio test` does
// not compile, so POST /capture must reach it through an injected handler and
// never an `extern`. This file linking is the regression.
void testHttpServerAcceptsInjectedCaptureHandler() {
    httpServer::setCaptureHandler(fakeCaptureHandler);
    httpServer::start();
    TEST_ASSERT_TRUE(httpServer::isRunning());
    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isRunning());
    httpServer::setCaptureHandler(nullptr);
}

// stop() must clear the in-flight upload flag: an upload torn down with the
// server never reaches UPLOAD_FILE_END/ABORTED, and a latched true would make
// every later SWITCH reject as UPLOAD_IN_PROGRESS.
void testHttpServerStopClearsUploadFlag() {
    httpServer::start();
    httpServer::stop();
    TEST_ASSERT_FALSE(httpServer::isUploading());
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    delay(2000);

    UNITY_BEGIN();
    RUN_TEST(testHttpServerInitialState);
    RUN_TEST(testHttpServerStartStop);
    RUN_TEST(testHttpServerDoubleStart);
    RUN_TEST(testHttpServerDoubleStop);
    RUN_TEST(testHttpServerStartRegistersPhotoRoute);
    RUN_TEST(testHttpServerAcceptsInjectedTransportHooks);
    RUN_TEST(testHttpServerAcceptsInjectedCaptureHandler);
    RUN_TEST(testHttpServerStopClearsUploadFlag);
    UNITY_END();
}

void loop() { delay(1000); }
