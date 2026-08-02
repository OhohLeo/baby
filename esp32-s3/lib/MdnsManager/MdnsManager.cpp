#include "MdnsManager.h"
#include "Config.h"
#include "Logger.h"

#include <ESPmDNS.h>

namespace mdnsManager {

static bool s_started = false;

bool start() {
    // Idempotent: CONNECT after auto-reconnect (or a second CONNECT) used to
    // call MDNS.begin() again and then fail addService("http.tcp") while still
    // logging success. Keep a single registration for the session.
    if (s_started) {
        LOG_INFO(TAG_MDNS, "mDNS already running: %s.local", cfg::BLE_DEVICE_NAME);
        return true;
    }

    if (!MDNS.begin(cfg::BLE_DEVICE_NAME)) {
        LOG_ERROR(TAG_MDNS, "mDNS start failed");
        return false;
    }

    if (!MDNS.addService("http", "tcp", 80)) {
        LOG_ERROR(TAG_MDNS, "mDNS addService http.tcp failed");
        MDNS.end();
        return false;
    }

    s_started = true;
    LOG_INFO(TAG_MDNS, "mDNS started: %s.local", cfg::BLE_DEVICE_NAME);
    return true;
}

void stop() {
    if (!s_started) {
        return;
    }
    MDNS.end();
    s_started = false;
    LOG_INFO(TAG_MDNS, "mDNS stopped");
}

}
