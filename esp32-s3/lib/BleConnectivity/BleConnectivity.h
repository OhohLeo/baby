#ifndef BLE_CONNECTIVITY_H
#define BLE_CONNECTIVITY_H

#include <Arduino.h>
#include <BLEServer.h>

namespace bleConnectivity {

void init();
void startAdvertising();
void stopAdvertising();
void notifyStatus(const String& payload);
BLECharacteristic* getCommandCharacteristic();

using CommandCallback = void (*)(const String& command);
void setCommandCallback(CommandCallback callback);

}

#endif
