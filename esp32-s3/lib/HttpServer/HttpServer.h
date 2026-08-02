#ifndef HTTP_SERVER_H
#define HTTP_SERVER_H

#include <Arduino.h>

namespace httpServer {

void start();
void stop();
bool isRunning();
void handleClient();

// Invoked on every HTTP request that proves the app is alive (health/status/
// upload/etc). Lets the owner reset its inactivity timer without BLE PING.
using ActivityCallback = void (*)();
void setActivityCallback(ActivityCallback callback);

}

#endif
