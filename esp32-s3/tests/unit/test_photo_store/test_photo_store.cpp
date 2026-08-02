#include <Arduino.h>
#include <unity.h>

#include <Preferences.h>

#include "Config.h"
#include "DeepSleep.h"
#include "PhotoStore.h"

namespace {

uint32_t s_savedNextId = 0;
bool s_hadSaved = false;

void saveCounter() {
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_PHOTO_NAMESPACE, true)) {
        s_hadSaved = false;
        return;
    }
    s_hadSaved = prefs.isKey(cfg::NVS_PHOTO_NEXT_ID_KEY);
    s_savedNextId = prefs.getUInt(cfg::NVS_PHOTO_NEXT_ID_KEY, 0);
    prefs.end();
}

void restoreCounter() {
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_PHOTO_NAMESPACE, false)) {
        return;
    }
    if (s_hadSaved) {
        prefs.putUInt(cfg::NVS_PHOTO_NEXT_ID_KEY, s_savedNextId);
    } else {
        prefs.remove(cfg::NVS_PHOTO_NEXT_ID_KEY);
    }
    prefs.end();
    photoStore::resetForTest();
}

void seedNextId(uint32_t value) {
    Preferences prefs;
    TEST_ASSERT_TRUE(prefs.begin(cfg::NVS_PHOTO_NAMESPACE, false));
    prefs.putUInt(cfg::NVS_PHOTO_NEXT_ID_KEY, value);
    prefs.end();
    photoStore::resetForTest();
}

}  // namespace

void testParseIdAcceptsCanonicalAndPadded() {
    uint32_t id = 999u;
    TEST_ASSERT_TRUE(photoStore::parseId("0", id));
    TEST_ASSERT_EQUAL_UINT32(0u, id);
    TEST_ASSERT_TRUE(photoStore::parseId("42", id));
    TEST_ASSERT_EQUAL_UINT32(42u, id);
    TEST_ASSERT_TRUE(photoStore::parseId("000042", id));
    TEST_ASSERT_EQUAL_UINT32(42u, id);
    TEST_ASSERT_TRUE(photoStore::parseId("999999", id));
    TEST_ASSERT_EQUAL_UINT32(999999u, id);
}

void testParseIdRejectsMalformed() {
    uint32_t id = 0;
    TEST_ASSERT_FALSE(photoStore::parseId("", id));
    TEST_ASSERT_FALSE(photoStore::parseId(nullptr, id));
    TEST_ASSERT_FALSE(photoStore::parseId("abc", id));
    TEST_ASSERT_FALSE(photoStore::parseId("4a2", id));
    TEST_ASSERT_FALSE(photoStore::parseId("1000000", id));
    TEST_ASSERT_FALSE(photoStore::parseId("-1", id));
    TEST_ASSERT_FALSE(photoStore::parseId(" 42", id));
}

void testParseIdFilenameRoundTrip() {
    uint32_t id = 0;
    TEST_ASSERT_TRUE(photoStore::parseId("42", id));
    char path[cfg::FILENAME_BUF_SIZE];
    deepsleep::generateFilename(path, sizeof(path), static_cast<int32_t>(id));
    TEST_ASSERT_EQUAL_STRING("/photos/photo_000042.jpg", path);

    TEST_ASSERT_TRUE(photoStore::parseId("000042", id));
    deepsleep::generateFilename(path, sizeof(path), static_cast<int32_t>(id));
    TEST_ASSERT_EQUAL_STRING("/photos/photo_000042.jpg", path);
}

void testReserveWithoutCommitReusesId() {
    seedNextId(7);
    uint32_t first = 0;
    uint32_t second = 0;
    TEST_ASSERT_TRUE(photoStore::reserveId(first));
    TEST_ASSERT_EQUAL_UINT32(7u, first);
    TEST_ASSERT_TRUE(photoStore::reserveId(second));
    TEST_ASSERT_EQUAL_UINT32(7u, second);
}

void testCommitAdvancesNextIdAndSurvivesReopen() {
    seedNextId(20);
    uint32_t id = 0;
    TEST_ASSERT_TRUE(photoStore::reserveId(id));
    TEST_ASSERT_EQUAL_UINT32(20u, id);
    TEST_ASSERT_TRUE(photoStore::commitId(id));

    Preferences prefs;
    TEST_ASSERT_TRUE(prefs.begin(cfg::NVS_PHOTO_NAMESPACE, true));
    const uint32_t persisted = prefs.getUInt(cfg::NVS_PHOTO_NEXT_ID_KEY, 0);
    prefs.end();
    TEST_ASSERT_EQUAL_UINT32(21u, persisted);

    photoStore::resetForTest();
    TEST_ASSERT_TRUE(photoStore::reserveId(id));
    TEST_ASSERT_EQUAL_UINT32(21u, id);
}

void testCeilingSaturatesWithoutWrap() {
    seedNextId(cfg::PHOTO_ID_MAX);
    uint32_t id = 0;
    TEST_ASSERT_TRUE(photoStore::reserveId(id));
    TEST_ASSERT_EQUAL_UINT32(cfg::PHOTO_ID_MAX, id);
    TEST_ASSERT_TRUE(photoStore::commitId(id));
    TEST_ASSERT_FALSE(photoStore::reserveId(id));
}

void setUp(void) {
    saveCounter();
    photoStore::resetForTest();
}

void tearDown(void) {
    restoreCounter();
}

void setup() {
    Serial.begin(115200);
    delay(2000);

    UNITY_BEGIN();
    RUN_TEST(testParseIdAcceptsCanonicalAndPadded);
    RUN_TEST(testParseIdRejectsMalformed);
    RUN_TEST(testParseIdFilenameRoundTrip);
    RUN_TEST(testReserveWithoutCommitReusesId);
    RUN_TEST(testCommitAdvancesNextIdAndSurvivesReopen);
    RUN_TEST(testCeilingSaturatesWithoutWrap);
    UNITY_END();
}

void loop() {
    delay(1000);
}
