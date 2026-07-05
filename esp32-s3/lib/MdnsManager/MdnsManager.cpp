#include "MdnsManager.h"
#include "Config.h"
#include "Logger.h"

#include <ESPmDNS.h>

namespace mdnsManager {

bool start() {
    if (MDNS.begin(cfg::BLE_DEVICE_NAME)) {
        MDNS.addService("http", "tcp", 80);
        LOG_INFO(TAG_MDNS, "mDNS started: %s.local", cfg::BLE_DEVICE_NAME);
        return true;
    }
    
    LOG_ERROR(TAG_MDNS, "mDNS start failed");
    return false;
}

void stop() {
    MDNS.end();
    LOG_INFO(TAG_MDNS, "mDNS stopped");
}

}
