#include "BleConnectivity.h"
#include "Config.h"
#include "Logger.h"

#include <BLEDevice.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <BLEDescriptor.h>

static BLEServer* pServer = nullptr;
static BLECharacteristic* pCommandChar = nullptr;
static BLECharacteristic* pStatusChar = nullptr;
static bleConnectivity::CommandCallback commandCallback = nullptr;

volatile bool linkReadyEmitted = false;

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

class ServerCallbacks : public BLEServerCallbacks {
    void onConnect(BLEServer* pServer) override {
        linkReadyEmitted = false;
        LOG_INFO(TAG_BLE, "Central connected");
    }

    void onDisconnect(BLEServer* pServer) override {
        linkReadyEmitted = false;
        LOG_INFO(TAG_BLE, "Central disconnected, resuming advertising");
        pServer->startAdvertising();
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

namespace bleConnectivity {

void init() {
    BLEDevice::init(cfg::BLE_DEVICE_NAME);
    BLEDevice::setMTU(128);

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

    BLEService* pDeviceInfo = pServer->createService("0000180a-0000-1000-8000-00805f9b34fb");
    BLECharacteristic* pFirmwareRevision = pDeviceInfo->createCharacteristic(
        "00002a26-0000-1000-8000-00805f9b34fb",
        BLECharacteristic::PROPERTY_READ
    );
    pFirmwareRevision->setValue(cfg::FIRMWARE_REVISION);

    pBabyControl->start();
    pDeviceInfo->start();

    LOG_INFO(TAG_BLE, "BLE GATT server initialized");
}

void startAdvertising() {
    BLEAdvertising* pAdvertising = BLEDevice::getAdvertising();
    pAdvertising->addServiceUUID(cfg::BLE_SERVICE_BABY_CONTROL);
    pAdvertising->setScanResponse(true);
    pAdvertising->setMinPreferred(0x06);
    pAdvertising->setMaxPreferred(0x12);
    BLEDevice::startAdvertising();
    LOG_INFO(TAG_BLE, "BLE advertising started");
}

void stopAdvertising() {
    BLEDevice::getAdvertising()->stop();
    LOG_INFO(TAG_BLE, "BLE advertising stopped");
}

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

}
