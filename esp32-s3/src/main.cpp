#include <Arduino.h>
#include <ctime>
#include <array>
#include "Config.h"
#include "Storage.h"

static const uint8_t MOCK_JPEG[] PROGMEM = {
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43,
    0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09,
    0x09, 0x08, 0x0A, 0x0C, 0x14, 0x0D, 0x0C, 0x0B, 0x0B, 0x0C, 0x19, 0x12,
    0x13, 0x0F, 0x14, 0x1D, 0x1A, 0x1F, 0x1E, 0x1D, 0x1A, 0x1C, 0x1C, 0x20,
    0x24, 0x2E, 0x27, 0x20, 0x22, 0x2C, 0x23, 0x1C, 0x1C, 0x28, 0x37, 0x29,
    0x2C, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1F, 0x27, 0x39, 0x3D, 0x38, 0x32,
    0x3C, 0x2E, 0x33, 0x34, 0x32, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x01,
    0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xFF, 0xC4, 0x00, 0x1F, 0x00, 0x00,
    0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
    0x09, 0x0A, 0x0B, 0xFF, 0xC4, 0x00, 0xB5, 0x10, 0x00, 0x02, 0x01, 0x03,
    0x03, 0x02, 0x04, 0x03, 0x05, 0x05, 0x04, 0x04, 0x00, 0x00, 0x01, 0x7D,
    0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00, 0x7B, 0x40,
    0x1B, 0xFF, 0xD9,
};

static volatile bool isWriting = false;
static int lastButtonState = HIGH;
static int currentButtonState = HIGH;
static unsigned long lastDebounceTime = 0;

void generateFilename(char* buffer, size_t bufferSize) {
    time_t now = time(nullptr);
    struct tm timeinfo;
    localtime_r(&now, &timeinfo);
    strftime(buffer, bufferSize, "/IMG_%Y%m%d_%H%M%S.jpg", &timeinfo);
}

void handleButtonPress() {
    int reading = digitalRead(cfg::ButtonPins::BUTTON);

    if (reading != lastButtonState) {
        lastDebounceTime = millis();
    }

    if ((millis() - lastDebounceTime) > cfg::Timing::DEBOUNCE_DELAY_MS) {
        if (reading != currentButtonState) {
            currentButtonState = reading;
            if (currentButtonState == LOW && !isWriting) {
                Serial.printf("[%lu] [INFO] Button pressed (falling edge)\n", millis());
                isWriting = true;
                Serial.printf("[%lu] [INFO] Button disabled during write\n", millis());

                std::array<char, cfg::FILENAME_BUF_SIZE> filename{};
                generateFilename(filename.data(), filename.size());
                Serial.printf("[%lu] [INFO] Generating filename: %s\n", millis(), filename.data());

                bool success = storage::saveFile(filename.data(), MOCK_JPEG, sizeof(MOCK_JPEG));
                const char* level = success ? "INFO" : "ERROR";
                const char* msg = success ? "Photo saved successfully" : "Photo save failed";
                Serial.printf("[%lu] [%s] %s\n", millis(), level, msg);

                isWriting = false;
                Serial.printf("[%lu] [INFO] Button re-enabled\n", millis());
            }
        }
    }

    lastButtonState = reading;
}

// cppcheck-suppress unusedFunction
void setup() {
    Serial.begin(115200);
    Serial.printf("[%lu] [INFO] ESP32-S3 Digital Camera PoC starting\n", millis());

    pinMode(cfg::ButtonPins::BUTTON, INPUT_PULLUP);

    if (!storage::initStorage()) {
        Serial.printf("[%lu] [ERROR] Storage initialization failed\n", millis());
    }

    Serial.printf("[%lu] [INFO] Setup complete\n", millis());
}

// cppcheck-suppress unusedFunction
void loop() {
    handleButtonPress();
}
