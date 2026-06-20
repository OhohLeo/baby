#include "BleConnectivity.h"
#include "BleCommandParser.h"
#include "Config.h"
#include "Logger.h"

#include <BLEDevice.h>
#include <BLEUtils.h>
#include <BLE2902.h>

static BLEServer* pServer = nullptr;
static BLECharacteristic* pCommandChar = nullptr;
static BLECharacteristic* pStatusChar = nullptr;
static bleConnectivity::CommandCallback commandCallback = nullptr;

class CommandCallbackHandler : public BLECharacteristicCallbacks {
    void onWrite(BLECharacteristic* pCharacteristic) override {
        String value = pCharacteristic->getValue().c_str();
        bleCommandParser::ParsedCommand cmd = bleCommandParser::parse(value);
        
        LOG_INFO(TAG_BLE, "Command received: type=%d", static_cast<int>(cmd.type));
        
        if (commandCallback) {
            commandCallback(value);
        }
    }
};

static CommandCallbackHandler commandHandler;

namespace bleConnectivity {

void init() {
    BLEDevice::init(cfg::BLE_DEVICE_NAME);
    BLEDevice::setMTU(128);

    pServer = BLEDevice::createServer();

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
    pStatusChar->addDescriptor(new BLE2902());

    BLEService* pDeviceInfo = pServer->createService("0000180a-0000-1000-8000-00805f9b34fb");
    BLECharacteristic* pFirmwareRevision = pDeviceInfo->createCharacteristic(
        "00002a26-0000-1000-8000-00805f9b34fb",
        BLECharacteristic::PROPERTY_READ
    );
    pFirmwareRevision->setValue("v0.1.0");

    pBabyControl->start();
    pDeviceInfo->start();

    LOG_INFO(TAG_BLE, "BLE GATT server initialized");
}

void startAdvertising() {
    BLEAdvertising* pAdvertising = BLEDevice::getAdvertising();
    pAdvertising->addServiceUUID(cfg::BLE_SERVICE_BABY_CONTROL);
    pAdvertising->setScanResponse(true);
    pAdvertising->setMinPreferred(0x06);
    pAdvertising->setMinPreferred(0x12);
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

void notifyTransferProgress(uint8_t percent) {
    notifyStatus("TRANSFER_PROGRESS:" + String(percent));
}

BLECharacteristic* getCommandCharacteristic() {
    return pCommandChar;
}

void setCommandCallback(CommandCallback callback) {
    commandCallback = callback;
}

}
