#include <Arduino.h>
#include <Preferences.h>
#include <SD_MMC.h>
#include <unity.h>

#include "Config.h"
#include "DeepSleep.h"
#include "PhotoStore.h"
#include "Storage.h"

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

// A reconcile that FAILS must not burn the one-shot latch. The old code set
// s_reconciled before the fallible directory scan, so a single transient
// failure (SD hiccup, or a /photos directory not created yet — it is created
// lazily on first write) made every later reconcile a no-op `return true`
// without advancing next_id. The caller then re-reserved the same colliding id
// and gave up: PHOTO_FAILED on every capture until reboot, on a healthy card.
//
// Observable without faulting the card: a failed reconcile must still be
// retryable, i.e. it keeps reporting failure rather than latching to success.
void testFailedReconcileStaysRetryable() {
    if (!storage::ensureMounted()) {
        TEST_IGNORE_MESSAGE("no SD card — reconcile latch test needs storage");
    }
    if (SD_MMC.exists(cfg::PHOTO_DIR)) {
        TEST_IGNORE_MESSAGE("/photos exists — cannot exercise the failure path");
    }

    // /photos is absent, so the scan cannot open it and reconcile fails.
    TEST_ASSERT_FALSE(photoStore::reconcileWithStorage());
    // Second call must re-attempt, NOT short-circuit on a latch set by the
    // first (failed) attempt.
    TEST_ASSERT_FALSE(photoStore::reconcileWithStorage());
}

void setUp(void) {
    saveCounter();
    photoStore::resetForTest();
}

void tearDown(void) { restoreCounter(); }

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
    RUN_TEST(testFailedReconcileStaysRetryable);
    UNITY_END();
}

void loop() { delay(1000); }
