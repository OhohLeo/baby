#include <Arduino.h>
#include <SD_MMC.h>
#include <unity.h>
#include "Config.h"

static const uint8_t TEST_JPEG[] = {
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9,
};

void testSDInit() {
    SD_MMC.setPins(cfg::SdMmcPins::SD_MMC_CLK, cfg::SdMmcPins::SD_MMC_CMD, cfg::SdMmcPins::SD_MMC_D0);
    bool result = SD_MMC.begin("/sdcard", true);
    TEST_ASSERT_TRUE(result);
}

void testFileWrite() {
    File file = SD_MMC.open("/test_img.jpg", FILE_WRITE);
    TEST_ASSERT_TRUE(file);
    size_t written = file.write(TEST_JPEG, sizeof(TEST_JPEG));
    file.close();
    TEST_ASSERT_EQUAL(sizeof(TEST_JPEG), written);
}

void testFileRead() {
    File file = SD_MMC.open("/test_img.jpg");
    TEST_ASSERT_TRUE(file);
    size_t size = file.size();
    file.close();
    TEST_ASSERT_EQUAL(sizeof(TEST_JPEG), size);
}

void testInvalidPath() {
    // SD.open(FILE_WRITE) does not create missing parent directories, so a write
    // under a nonexistent directory must fail to open.
    File file = SD_MMC.open("/nonexistent_dir/test.jpg", FILE_WRITE);
    bool opened = static_cast<bool>(file);
    if (opened) {
        file.close();
        SD_MMC.remove("/nonexistent_dir/test.jpg");
    }
    TEST_ASSERT_FALSE(opened);
}

void setUp(void) {}
void tearDown(void) {}

void setup() {
    Serial.begin(115200);
    delay(1000);

    UNITY_BEGIN();
    RUN_TEST(testSDInit);
    RUN_TEST(testFileWrite);
    RUN_TEST(testFileRead);
    RUN_TEST(testInvalidPath);
    UNITY_END();
}

void loop() {
    delay(1000);
}
