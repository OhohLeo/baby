#ifndef REVISIONS_H
#define REVISIONS_H

#include <Arduino.h>

// Function to get the firmware revision
String getFirmwareRevision();

// Function to get the hardware revision
String getHardwareRevision();

// Function to get the button pin
const int getButtonPin();

#endif // REVISIONS_H