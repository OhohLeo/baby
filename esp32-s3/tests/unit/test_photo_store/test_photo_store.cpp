#include <Arduino.h>
#include <Preferences.h>
#include <SD_MMC.h>
#include <unity.h>

#include <array>

#include "ClockCodec.h"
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

// --- Listing walk: taken_at rides with its id ------------------------------
//
// openapi PhotoIndexEntry.taken_at: present only when known, and the value is
// the photo's own. The bounded insertion sort shifts three arrays in lockstep;
// a capture time attached to the wrong id would be a silent lie in the gallery.

void testInsertNewestKeepsTakenAtWithItsId() {
    constexpr size_t kMax = 4;
    std::array<uint32_t, kMax> ids{};
    std::array<uint32_t, kMax> sizes{};
    std::array<uint32_t, kMax> taken{};
    size_t count = 0;
    // Arrival order is the directory's, i.e. arbitrary. taken_at = id * 10 for
    // dated entries, 0 for the undated odd ones.
    const uint32_t arrivals[] = {5, 9, 2, 7, 11, 1, 8, 3};
    for (uint32_t id : arrivals) {
        if (photoStore::entersPage(ids.data(), count, kMax, id)) {
            photoStore::insertNewest(ids.data(), sizes.data(), taken.data(), count, kMax, id,
                                     id * 100, (id % 2 == 0) ? id * 10 : 0);
        }
    }
    TEST_ASSERT_EQUAL_UINT32(kMax, static_cast<uint32_t>(count));
    const uint32_t wantIds[kMax] = {11, 9, 8, 7};
    for (size_t i = 0; i < kMax; ++i) {
        TEST_ASSERT_EQUAL_UINT32(wantIds[i], ids[i]);
        TEST_ASSERT_EQUAL_UINT32(wantIds[i] * 100, sizes[i]);
        TEST_ASSERT_EQUAL_UINT32((wantIds[i] % 2 == 0) ? wantIds[i] * 10 : 0, taken[i]);
    }
}

void testInsertNewestWithoutTakenAtBuffer() {
    std::array<uint32_t, 2> ids{};
    std::array<uint32_t, 2> sizes{};
    size_t count = 0;
    photoStore::insertNewest(ids.data(), sizes.data(), nullptr, count, 2, 3, 30, 999);
    photoStore::insertNewest(ids.data(), sizes.data(), nullptr, count, 2, 4, 40, 999);
    photoStore::insertNewest(ids.data(), sizes.data(), nullptr, count, 2, 1, 10, 999);
    TEST_ASSERT_EQUAL_UINT32(2, static_cast<uint32_t>(count));
    TEST_ASSERT_EQUAL_UINT32(4, ids[0]);
    TEST_ASSERT_EQUAL_UINT32(3, ids[1]);
}

void testEntersPageBounds() {
    const uint32_t full[] = {9, 7, 5};
    TEST_ASSERT_FALSE(photoStore::entersPage(full, 3, 3, 4));
    TEST_ASSERT_FALSE(photoStore::entersPage(full, 3, 3, 5));
    TEST_ASSERT_TRUE(photoStore::entersPage(full, 3, 3, 6));
    TEST_ASSERT_TRUE(photoStore::entersPage(full, 2, 3, 1));
    TEST_ASSERT_FALSE(photoStore::entersPage(full, 0, 0, 100));
}

// On the card: a dated photo, an undated one, one whose APP1 is damaged, and a
// non-photo file. Only the first reports a capture time.
namespace {

constexpr uint32_t kBase = 900100;  // out of the way of real photos
constexpr uint32_t kTakenAt = 1765625400;

const uint8_t kHead[] = {0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J',  'F',  'I',  'F',  0x00,
                         0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9};

void photoPath(uint32_t id, std::array<char, cfg::FILENAME_BUF_SIZE>& path) {
    deepsleep::generateFilename(path.data(), path.size(), static_cast<int32_t>(id));
}

bool writeStamped(uint32_t id, uint32_t takenAt, bool corrupt) {
    std::array<char, cfg::FILENAME_BUF_SIZE> path{};
    photoPath(id, path);
    if (takenAt == 0) {
        return storage::saveFile(path.data(), kHead, sizeof(kHead));
    }
    uint8_t app1[cfg::EXIF_APP1_MAX];
    const size_t n = clockCodec::buildExifApp1(takenAt, 60, app1, sizeof(app1));
    if (corrupt) {
        app1[10 + 68] = 'X';  // DateTimeOriginal no longer a date
    }
    const storage::Part parts[] = {{kHead, 20}, {app1, n}, {kHead + 20, sizeof(kHead) - 20}};
    return storage::saveFileParts(path.data(), parts, 3);
}

void removePhotos() {
    storage::SdLock guard;
    if (!guard.held()) return;
    for (uint32_t id = kBase; id < kBase + 4; ++id) {
        std::array<char, cfg::FILENAME_BUF_SIZE> path{};
        photoPath(id, path);
        if (SD_MMC.exists(path.data())) SD_MMC.remove(path.data());
    }
    if (SD_MMC.exists("/photos/notes.txt")) SD_MMC.remove("/photos/notes.txt");
}

}  // namespace

void testListingReadsTakenAtFromTheFile() {
    if (!storage::ensureMounted()) {
        TEST_IGNORE_MESSAGE("no SD card — listing read-back needs storage");
    }
    removePhotos();
    TEST_ASSERT_TRUE(writeStamped(kBase + 1, kTakenAt, false));
    TEST_ASSERT_TRUE(writeStamped(kBase + 2, 0, false));
    TEST_ASSERT_TRUE(writeStamped(kBase + 3, kTakenAt + 60, true));
    TEST_ASSERT_TRUE(storage::saveFile("/photos/notes.txt", kHead, sizeof(kHead)));

    std::array<uint32_t, 8> ids{};
    std::array<uint32_t, 8> sizes{};
    std::array<uint32_t, 8> taken{};
    taken.fill(0xDEADBEEF);
    size_t count = 0;
    TEST_ASSERT_TRUE(photoStore::listIds(kBase, kBase + 4, ids.data(), sizes.data(), taken.data(),
                                         ids.size(), count));
    TEST_ASSERT_EQUAL_UINT32(3, static_cast<uint32_t>(count));
    TEST_ASSERT_EQUAL_UINT32(kBase + 3, ids[0]);
    TEST_ASSERT_EQUAL_UINT32(0, taken[0]);  // damaged stamp -> undated, never garbage
    TEST_ASSERT_EQUAL_UINT32(kBase + 2, ids[1]);
    TEST_ASSERT_EQUAL_UINT32(0, taken[1]);  // undated
    TEST_ASSERT_EQUAL_UINT32(kBase + 1, ids[2]);
    TEST_ASSERT_EQUAL_UINT32(kTakenAt, taken[2]);
    TEST_ASSERT_EQUAL_UINT32(sizeof(kHead) + clockCodec::EXIF_APP1_SIZE, sizes[2]);

    // A one-entry page still carries the right entry's time; a null buffer is
    // the pre-feature call and must keep working.
    TEST_ASSERT_TRUE(
        photoStore::listIds(kBase, kBase + 2, ids.data(), sizes.data(), taken.data(), 1, count));
    TEST_ASSERT_EQUAL_UINT32(1, static_cast<uint32_t>(count));
    TEST_ASSERT_EQUAL_UINT32(kBase + 1, ids[0]);
    TEST_ASSERT_EQUAL_UINT32(kTakenAt, taken[0]);
    TEST_ASSERT_TRUE(photoStore::listIds(kBase, kBase + 4, ids.data(), sizes.data(), nullptr,
                                         ids.size(), count));
    TEST_ASSERT_EQUAL_UINT32(3, static_cast<uint32_t>(count));
    removePhotos();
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
    RUN_TEST(testInsertNewestKeepsTakenAtWithItsId);
    RUN_TEST(testInsertNewestWithoutTakenAtBuffer);
    RUN_TEST(testEntersPageBounds);
    RUN_TEST(testListingReadsTakenAtFromTheFile);
    UNITY_END();
}

void loop() { delay(1000); }
