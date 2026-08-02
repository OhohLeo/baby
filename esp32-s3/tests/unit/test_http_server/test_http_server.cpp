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
    UNITY_END();
}

void loop() {
    delay(1000);
}
