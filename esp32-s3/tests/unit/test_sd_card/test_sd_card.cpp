#include <Arduino.h>
#include <SD.h>
#include <SPI.h>
#include "Config.h"

static const uint8_t TEST_JPEG[] = {
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9,
};

void testSDInit() {
    Serial.println("=== TEST: SD Card Initialization ===");
    bool result = SD.begin(cfg::SpiPins::SPI_CS);
    if (result) {
        Serial.println("[PASS] SD card initialized successfully");
        uint8_t cardType = SD.cardType();
        if (cardType != CARD_NONE) {
            Serial.printf("[PASS] Card type detected: %u\n", cardType);
        } else {
            Serial.println("[WARN] No card type detected");
        }
    } else {
        Serial.println("[FAIL] SD card initialization failed");
    }
}

void testFileWrite() {
    Serial.println("\n=== TEST: File Write ===");
    File file = SD.open("/test_img.jpg", FILE_WRITE);
    if (!file) {
        Serial.println("[FAIL] Cannot open file for writing");
        return;
    }
    size_t written = file.write(TEST_JPEG, sizeof(TEST_JPEG));
    file.close();
    if (written == sizeof(TEST_JPEG)) {
        Serial.printf("[PASS] File written: %zu bytes\n", written);
    } else {
        Serial.printf("[FAIL] Partial write: %zu/%zu bytes\n", written, sizeof(TEST_JPEG));
    }
}

void testFileRead() {
    Serial.println("\n=== TEST: File Read ===");
    File file = SD.open("/test_img.jpg");
    if (!file) {
        Serial.println("[FAIL] Cannot open file for reading");
        return;
    }
    size_t size = file.size();
    file.close();
    if (size == sizeof(TEST_JPEG)) {
        Serial.printf("[PASS] File size matches: %zu bytes\n", size);
    } else {
        Serial.printf("[FAIL] File size mismatch: %zu (expected %zu)\n", size, sizeof(TEST_JPEG));
    }
}

void testInvalidPath() {
    Serial.println("\n=== TEST: Invalid Path Handling ===");
    File file = SD.open("/nonexistent_dir/test.jpg", FILE_WRITE);
    if (!file) {
        Serial.println("[PASS] Correctly rejected invalid path");
    } else {
        file.close();
        Serial.println("[WARN] Accepted invalid path (directory may have been created)");
    }
}

void setup() {
    Serial.begin(115200);
    delay(1000);
    Serial.println("\n========================================");
    Serial.println("SD Card Operations Test Suite");
    Serial.println("========================================\n");

    testSDInit();
    testFileWrite();
    testFileRead();
    testInvalidPath();

    Serial.println("\n========================================");
    Serial.println("Tests complete");
    Serial.println("========================================");
}

void loop() {
    delay(10000);
}
