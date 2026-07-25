#include "BleConnectivity.h"
#include "BleLogStreaming.h"
#include "Config.h"
#include "Logger.h"

#include <BLEDevice.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <BLEDescriptor.h>

#include <esp_gatts_api.h>  // esp_ble_gatts_cb_param_t (onMtuChanged payload)

static BLEServer* pServer = nullptr;
static BLECharacteristic* pCommandChar = nullptr;
static BLECharacteristic* pStatusChar = nullptr;
static BLECharacteristic* pLogControlChar = nullptr;
static BLECharacteristic* pLogStreamChar = nullptr;
static bleConnectivity::CommandCallback commandCallback = nullptr;

volatile bool linkReadyEmitted = false;

// Advertiser state. `advertising` backs isAdvertising(); `advertisingConfigured`
// makes the one-shot payload setup in startAdvertising() idempotent.
static bool advertising = false;
static bool advertisingConfigured = false;

class CommandCallbackHandler : public BLECharacteristicCallbacks {
    void onWrite(BLECharacteristic* pCharacteristic) override {
        std::string value = pCharacteristic->getValue();
        LOG_INFO(TAG_BLE, "Command received: %s", value.c_str());

        if (bleConnectivity::isPingPayload(value)) {
            if (pStatusChar) {
                pStatusChar->setValue(cfg::BLE_PAYLOAD_PONG);
                pStatusChar->notify();
                LOG_INFO(TAG_BLE, "PONG emitted");
            }
            return;
        }

        if (commandCallback) {
            commandCallback(String(value.c_str()));
        } else {
            LOG_WARNING(TAG_BLE, "Unknown command ignored: %s", value.c_str());
        }
    }
};

static CommandCallbackHandler commandHandler;

// Log Control (a1b2c3d4-...567b) writes carry exactly one uint8 opcode.
// Forward to bleLogStreaming for decode (idempotency + unknown opcode handling
// per feature.md §2 / contracts/ble/gatt-profile.yaml).
class LogControlCallbackHandler : public BLECharacteristicCallbacks {
    void onWrite(BLECharacteristic* pCharacteristic) override {
        std::string value = pCharacteristic->getValue();
        if (value.empty()) {
            LOG_WARNING(TAG_BLE, "Log Control write with empty payload ignored");
            return;
        }
        bleLogStreaming::onLogControlWrite(static_cast<uint8_t>(value[0]));
    }
};

static LogControlCallbackHandler logControlHandler;

class ServerCallbacks : public BLEServerCallbacks {
    void onConnect(BLEServer* pServer) override {
        linkReadyEmitted = false;
        // Capture the post-connect peer MTU via Bluedroid's getPeerMTU(connId).
        // The MTU exchange that finalizes the negotiated value arrives later
        // (ESP_GATTS_MTU_EVT → onMtuChanged below); caching here too means a
        // START opcode written immediately after connect sees the pre-exchange
        // value (23) and is refused by the `mtu < BLE_MTU_MIN_STREAMING` guard
        // rather than streaming 253-byte fragments into a 23-byte link.
        //
        // conn_id 0 is a VALID Bluedroid connection id (it is the one assigned
        // to the first central), so it must not be treated as "no connection" —
        // query getPeerMTU unconditionally, and never seed the cache with the
        // 256 floor, which would itself pass the guard.
        uint16_t connId = pServer->getConnId();
        uint16_t mtu = pServer->getPeerMTU(connId);
        bleLogStreaming::onNegotiatedMtu(mtu);
        LOG_INFO(TAG_BLE, "Central connected, MTU=%u (conn_id=%u)",
                 static_cast<unsigned int>(mtu),
                 static_cast<unsigned int>(connId));
    }

    void onMtuChanged(BLEServer* /*pServer*/,
                      esp_ble_gatts_cb_param_t* param) override {
        // Cache the negotiated MTU when the central/peripheral MTU exchange
        // (triggered by BLEDevice::setMTU(512)) completes. This is the
        // canonical update point for the refuse-below-256 START guard and
        // for the per-notify fragment cap `min(MTU,512)-3`.
        if (param == nullptr) {
            return;
        }
        uint16_t mtu = param->mtu.mtu;
        bleLogStreaming::onNegotiatedMtu(mtu);
        LOG_INFO(TAG_BLE, "Negotiated MTU updated=%u",
                 static_cast<unsigned int>(mtu));
    }

    void onDisconnect(BLEServer* pServer) override {
        linkReadyEmitted = false;
        // Streaming teardown BEFORE the existing `startAdvertising()` so
        // (a) the producer (logger::log) stops enqueuing into a teardown-bound
        // BLE ring, and (b) the `log_ble_stream` never notifies the
        // previously-subscribed central after the link dropped. The
        // `bleLogStreaming::onDisconnect()` helper flips streaming off,
        // clears central-subscribed, zeroes the cached MTU, and drops the
        // ring buffer.
        bleLogStreaming::onDisconnect();
        LOG_INFO(TAG_BLE, "Central disconnected, resuming advertising");
        pServer->startAdvertising();
        // Keep isAdvertising() honest: this path restarts the advertiser
        // without going through bleConnectivity::startAdvertising().
        advertising = true;
    }
};

static ServerCallbacks serverCallbacks;

class StatusCccdCallbacks : public BLEDescriptorCallbacks {
    void onWrite(BLEDescriptor* pDescriptor) override {
        BLE2902* pCccd = static_cast<BLE2902*>(pDescriptor);
        if (pCccd->getNotifications()) {
            bleConnectivity::emitLinkReady();
        }
    }
};

static StatusCccdCallbacks statusCccdCallbacks;

// Log Stream CCCD callbacks: a central writing the CCCD's Client Characteristic
// Configuration (enable/disable notifications) flips the
// `bleLogStreaming::s_centralSubscribed` flag. The stream task gates `notify()`
// on this flag so notifications never go into an unsubscribed peer.
class LogStreamCccdCallbacks : public BLEDescriptorCallbacks {
    void onWrite(BLEDescriptor* pDescriptor) override {
        BLE2902* pCccd = static_cast<BLE2902*>(pDescriptor);
        // bit 0 = notifications, bit 1 = indications; enabling either counts
        // as "central subscribed" for Log Stream's NOTIFY-only characteristic.
        bool enabled =
            (pCccd->getNotifications() != 0) || (pCccd->getIndications() != 0);
        bleLogStreaming::onStreamCccdEnabled(enabled);
    }
};

static LogStreamCccdCallbacks logStreamCccdCallbacks;

namespace bleConnectivity {

void init() {
    BLEDevice::init(cfg::BLE_DEVICE_NAME);
    // Bump the negotiated MTU to the contract-pinned target (512) before
    // createServer(). Bluedroid supports up to 512; the device later REFUSES to
    // start log streaming if the negotiated MTU drops below BLE_MTU_MIN_STREAMING
    // (256). See feature.md §2 / contracts/ble/gatt-profile.yaml.
    BLEDevice::setMTU(cfg::BLE_MTU_TARGET);

    pServer = BLEDevice::createServer();
    pServer->setCallbacks(&serverCallbacks);

    BLEService* pBabyControl = pServer->createService(cfg::BLE_SERVICE_BABY_CONTROL);

    pCommandChar = pBabyControl->createCharacteristic(
        cfg::BLE_CHAR_COMMAND,
        BLECharacteristic::PROPERTY_WRITE
    );
    pCommandChar->setCallbacks(&commandHandler);

    pStatusChar = pBabyControl->createCharacteristic(
        cfg::BLE_CHAR_STATUS,
        BLECharacteristic::PROPERTY_NOTIFY
    );
    BLE2902* pCccd = new BLE2902();
    pCccd->setCallbacks(&statusCccdCallbacks);
    pStatusChar->addDescriptor(pCccd);

    // Log Control — app→device Start/Stop for log streaming (uint8 opcode).
    // Spec §4 / contracts/ble/gatt-profile.yaml defines the on-wire opcodes
    // (START=0x01, STOP=0x00, 0x02–0xFF unknown→WARNING+ignore). The
    // `onWrite` callback decoding those opcodes lives in
    // `bleLogStreaming::onLogControlWrite` (forwarded via
    // `LogControlCallbackHandler`).
    // PROPERTY_WRITE_NR is required, not optional: feature.md §2 pins the
    // opcode writes as write-without-response-class, and both app paths issue
    // them that way (ble-plx `writeCharacteristicWithoutResponseForDevice`,
    // Web Bluetooth `writeValueWithoutResponse`). Without the WRITE_NR bit the
    // stack rejects those writes and START/STOP never reach the device.
    // PROPERTY_WRITE stays advertised so a with-response client also works.
    pLogControlChar = pBabyControl->createCharacteristic(
        cfg::BLE_CHAR_LOG_CONTROL,
        BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR
    );
    pLogControlChar->setCallbacks(&logControlHandler);

    // Log Stream — device→app notifications of UTF-8 log lines. A BLE2902
    // CCCD is attached (mirrors pStatusChar); the CCCD `onWrite` flips the
    // `bleLogStreaming::s_centralSubscribed` flag so the `log_ble_stream`
    // task gates `notify()` on subscription state.
    pLogStreamChar = pBabyControl->createCharacteristic(
        cfg::BLE_CHAR_LOG_STREAM,
        BLECharacteristic::PROPERTY_NOTIFY
    );
    BLE2902* pLogStreamCccd = new BLE2902();
    pLogStreamCccd->setCallbacks(&logStreamCccdCallbacks);
    pLogStreamChar->addDescriptor(pLogStreamCccd);

    BLEService* pDeviceInfo = pServer->createService("0000180a-0000-1000-8000-00805f9b34fb");
    BLECharacteristic* pFirmwareRevision = pDeviceInfo->createCharacteristic(
        "00002a26-0000-1000-8000-00805f9b34fb",
        BLECharacteristic::PROPERTY_READ
    );
    pFirmwareRevision->setValue(cfg::FIRMWARE_REVISION);

    pBabyControl->start();
    pDeviceInfo->start();

    // Initialize BLE log streaming subsystem. `init(pLogStreamChar)` allocates
    // the BLE log ring mutex, zeroes the ring, caches the Log Stream
    // characteristic pointer, and spawns the `log_ble_stream` FreeRTOS task
    // (4096 B stack, core 0) that drains the ring → notifies the central one
    // line per notify when both streaming is on and a peer has subscribed via
    // the Log Stream CCCD.
    bleLogStreaming::init(pLogStreamChar);

    // Register the BLE log sink with the Logger so `logger::log()` enqueues
    // the same `json_line` payload Serial/SD emit when streaming is active.
    // Inverts the dependency so the Logger lib never needs to know about
    // BLE headers (PlatformIO LDF would otherwise not propagate the ESP32
    // BLE Arduino headers into the Logger library compile path).
    logger::setBleLogSink(&bleLogStreaming::logStreamingEnqueue);

    LOG_INFO(TAG_BLE, "BLE GATT server initialized");
}

void startAdvertising() {
    BLEAdvertising* pAdvertising = BLEDevice::getAdvertising();
    // The payload setup is additive — addServiceUUID() appends to the
    // advertisement data every call, so repeating it would grow the packet
    // past the 31-byte limit. Configure once, then only (re)start.
    if (!advertisingConfigured) {
        pAdvertising->addServiceUUID(cfg::BLE_SERVICE_BABY_CONTROL);
        pAdvertising->setScanResponse(true);
        pAdvertising->setMinPreferred(0x06);
        pAdvertising->setMaxPreferred(0x12);
        advertisingConfigured = true;
    }
    BLEDevice::startAdvertising();
    advertising = true;
    LOG_INFO(TAG_BLE, "BLE advertising started");
}

void stopAdvertising() {
    BLEDevice::getAdvertising()->stop();
    advertising = false;
    LOG_INFO(TAG_BLE, "BLE advertising stopped");
}

bool isAdvertising() { return advertising; }

void notifyStatus(const String& payload) {
    if (pStatusChar) {
        pStatusChar->setValue(payload.c_str());
        pStatusChar->notify();
        LOG_DEBUG(TAG_BLE, "BLE notify: %s", payload.c_str());
    }
}

void notifyConnected(const String& mode) {
    notifyStatus("CONNECTED:" + mode);
}

void notifyErrorWifi() {
    notifyStatus("ERROR_WIFI");
}

void notifyIpReady(const String& ip) {
    notifyStatus("IP_READY:" + ip);
}

BLECharacteristic* getCommandCharacteristic() {
    return pCommandChar;
}

void setCommandCallback(CommandCallback callback) {
    commandCallback = callback;
}

void emitLinkReady() {
    if (!linkReadyEmitted) {
        linkReadyEmitted = true;
        if (pStatusChar) {
            pStatusChar->setValue(cfg::BLE_PAYLOAD_LINK_READY);
            pStatusChar->notify();
            LOG_INFO(TAG_BLE, "LINK_READY emitted");
        }
    }
}

bool isLinkReadyEmitted() {
    return linkReadyEmitted;
}

void resetLinkReadyForTest() {
    linkReadyEmitted = false;
}

bool trySetLinkReadyForTest() {
    if (!linkReadyEmitted) {
        linkReadyEmitted = true;
        return true;
    }
    return false;
}

bool isPingPayload(const std::string& value) {
    return value == cfg::BLE_PAYLOAD_PING;
}

}  // namespace bleConnectivity
