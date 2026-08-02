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

// True while a `POST /upload` is in flight (set on UPLOAD_FILE_START, cleared
// on UPLOAD_FILE_END / UPLOAD_FILE_ABORTED — the same window `s_uploadSdLocked`
// covers). Used by the SWITCH handler's in-flight-work rejection (feature.md
// §2.3.1 Lock/Busy — HTTP 409 {"error":"UPLOAD_IN_PROGRESS"}; BLE
// SWITCH_FAILED:<kind>) and by permission "no transport change mid-upload".
bool isUploading();

}

#endif
