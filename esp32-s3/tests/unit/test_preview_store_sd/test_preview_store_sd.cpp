#include <Arduino.h>
#include <SD_MMC.h>
#include <unity.h>

#include <array>

#include "Config.h"
#include "DeepSleep.h"
#include "PreviewStore.h"
#include "Storage.h"

// The SD-backed thumb tier: persistence, the stale-thumb guard, and the
// "derived files must never outlive their photo" orphan rule. Needs a real
// card, so this suite is in the `wokwi` test_ignore list alongside test_sd_card.

namespace {

const uint8_t kJpeg64x48[] = {
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43, 0x00, 0x0D, 0x09, 0x0A, 0x0B, 0x0A, 0x08, 0x0D,
    0x0B, 0x0A, 0x0B, 0x0E, 0x0E, 0x0D, 0x0F, 0x13, 0x20, 0x15, 0x13, 0x12, 0x12, 0x13, 0x27, 0x1C,
    0x1E, 0x17, 0x20, 0x2E, 0x29, 0x31, 0x30, 0x2E, 0x29, 0x2D, 0x2C, 0x33, 0x3A, 0x4A, 0x3E, 0x33,
    0x36, 0x46, 0x37, 0x2C, 0x2D, 0x40, 0x57, 0x41, 0x46, 0x4C, 0x4E, 0x52, 0x53, 0x52, 0x32, 0x3E,
    0x5A, 0x61, 0x5A, 0x50, 0x60, 0x4A, 0x51, 0x52, 0x4F, 0xFF, 0xDB, 0x00, 0x43, 0x01, 0x0E, 0x0E,
    0x0E, 0x13, 0x11, 0x13, 0x26, 0x15, 0x15, 0x26, 0x4F, 0x35, 0x2D, 0x35, 0x4F, 0x4F, 0x4F, 0x4F,
    0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F,
    0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F,
    0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0x4F, 0xFF, 0xC0,
    0x00, 0x11, 0x08, 0x00, 0x30, 0x00, 0x40, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11,
    0x01, 0xFF, 0xC4, 0x00, 0x16, 0x00, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x06, 0xFF, 0xC4, 0x00, 0x16, 0x10, 0x01, 0x01,
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x13,
    0x61, 0xFF, 0xC4, 0x00, 0x17, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x05, 0x03, 0xFF, 0xC4, 0x00, 0x16, 0x11, 0x01,
    0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x12, 0x13, 0xFF, 0xDA, 0x00, 0x0C, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3F, 0x00,
    0xCD, 0xCB, 0x09, 0x62, 0xD9, 0x12, 0x5B, 0xBB, 0x8C, 0x22, 0x96, 0x12, 0xC5, 0xB2, 0x24, 0x6E,
    0x42, 0x29, 0x61, 0x2C, 0x5B, 0x22, 0x46, 0xE4, 0x22, 0x96, 0x12, 0xC5, 0xB2, 0x24, 0x6E, 0x42,
    0xE9, 0x12, 0x5D, 0x22, 0x4C, 0x6D, 0xD6, 0x42, 0x19, 0x12, 0x5D, 0x22, 0x46, 0xE4, 0x21, 0x91,
    0x25, 0xD2, 0x24, 0x6E, 0x42, 0x19, 0x12, 0x5D, 0x22, 0x46, 0xE4, 0x2E, 0x91, 0x25, 0xD2, 0x24,
    0xC5, 0xDD, 0x6C, 0x21, 0x91, 0x25, 0xD2, 0x24, 0x6E, 0x42, 0x19, 0x12, 0x5D, 0x22, 0x46, 0xE4,
    0x21, 0x91, 0x25, 0xD2, 0x24, 0x6E, 0x43, 0xFF, 0xD9,
};

constexpr uint32_t kId = 900001 % (cfg::PHOTO_ID_MAX + 1);  // out of the way of real photos

void pathsFor(uint32_t id, std::array<char, cfg::FILENAME_BUF_SIZE>& thumb,
              std::array<char, cfg::FILENAME_BUF_SIZE>& photo) {
    previewStore::thumbPath(thumb.data(), thumb.size(), id);
    deepsleep::generateFilename(photo.data(), photo.size(), static_cast<int32_t>(id));
}

void removeBoth(uint32_t id) {
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(id, thumb, photo);
    storage::SdLock guard;
    if (!guard.held()) {
        return;
    }
    if (SD_MMC.exists(thumb.data())) {
        SD_MMC.remove(thumb.data());
    }
    if (SD_MMC.exists(photo.data())) {
        SD_MMC.remove(photo.data());
    }
}

// Stand in for a real capture: a file at the photo path is all the tier-2 gate
// looks at.
void writePhotoPlaceholder(uint32_t id) {
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(id, thumb, photo);
    TEST_ASSERT_TRUE(storage::saveFile(photo.data(), kJpeg64x48, sizeof(kJpeg64x48)));
}

bool thumbExists(uint32_t id) {
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(id, thumb, photo);
    storage::SdLock guard;
    return guard.held() && SD_MMC.exists(thumb.data());
}

}  // namespace

void setUp() {
    previewStore::init();
    TEST_ASSERT_TRUE(storage::ensureMounted());
    removeBoth(kId);
}

void tearDown() {
    removeBoth(kId);
    previewStore::resetForTest();
}

void testPersistWritesThumbNextToNothingElse() {
    writePhotoPlaceholder(kId);
    TEST_ASSERT_TRUE(previewStore::generate(kId, kJpeg64x48, sizeof(kJpeg64x48)));
    TEST_ASSERT_TRUE(previewStore::persist(kId));
    TEST_ASSERT_TRUE(thumbExists(kId));
    // The thumb lives OUTSIDE the archive directory, so the reconciliation scan
    // over PHOTO_DIR sees exactly the entry count it sees today.
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(kId, thumb, photo);
    TEST_ASSERT_EQUAL_STRING("/thumbs/photo_900001.jpg", thumb.data());
    TEST_ASSERT_EQUAL_STRING("/photos/photo_900001.jpg", photo.data());
}

void testTierTwoRoundTripsTheSameBytes() {
    writePhotoPlaceholder(kId);
    TEST_ASSERT_TRUE(previewStore::generate(kId, kJpeg64x48, sizeof(kJpeg64x48)));
    previewStore::Handle fromRam = previewStore::acquire(kId);
    TEST_ASSERT_TRUE(fromRam.valid);
    const size_t ramLen = fromRam.len;
    std::array<uint8_t, 64> head{};
    memcpy(head.data(), fromRam.data, head.size());
    TEST_ASSERT_TRUE(previewStore::persist(kId));
    previewStore::release(fromRam);

    // Drop the RAM tier and come back from the card: byte identity is what
    // keeps a client's cached ETag valid across an eviction.
    previewStore::clearAll("test");
    previewStore::Handle fromSd = previewStore::acquireFromStorage(kId);
    TEST_ASSERT_TRUE(fromSd.valid);
    TEST_ASSERT_EQUAL_UINT32(ramLen, fromSd.len);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(head.data(), fromSd.data, head.size());
    previewStore::release(fromSd);
}

void testStaleThumbIsReplacedNotInherited() {
    writePhotoPlaceholder(kId);
    // Seed a thumb from a DIFFERENT image, as a deleted photo reusing this id
    // would leave behind.
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(kId, thumb, photo);
    TEST_ASSERT_TRUE(storage::saveFile(thumb.data(), kJpeg64x48, sizeof(kJpeg64x48)));

    TEST_ASSERT_TRUE(previewStore::generate(kId, kJpeg64x48, sizeof(kJpeg64x48)));
    previewStore::Handle fresh = previewStore::acquire(kId);
    TEST_ASSERT_TRUE(fresh.valid);
    const size_t freshLen = fresh.len;
    previewStore::release(fresh);
    TEST_ASSERT_TRUE(previewStore::persist(kId));

    // remove-before-write means what is on the card is the CURRENT preview,
    // never the seeded one.
    previewStore::clearAll("test");
    previewStore::Handle reloaded = previewStore::acquireFromStorage(kId);
    TEST_ASSERT_TRUE(reloaded.valid);
    TEST_ASSERT_EQUAL_UINT32(freshLen, reloaded.len);
    TEST_ASSERT_NOT_EQUAL(sizeof(kJpeg64x48), reloaded.len);
    previewStore::release(reloaded);
}

void testOrphanThumbIsRefusedAndReaped() {
    // A thumb whose photo is gone: the contract says a derived file must never
    // outlive the photo it came from.
    writePhotoPlaceholder(kId);
    TEST_ASSERT_TRUE(previewStore::generate(kId, kJpeg64x48, sizeof(kJpeg64x48)));
    TEST_ASSERT_TRUE(previewStore::persist(kId));
    previewStore::clearAll("test");

    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(kId, thumb, photo);
    {
        storage::SdLock guard;
        TEST_ASSERT_TRUE(guard.held());
        TEST_ASSERT_TRUE(SD_MMC.remove(photo.data()));
    }

    // Refused — so the request falls through to the full path and gets the same
    // 404 the endpoint gives today for a photo that does not exist...
    previewStore::Handle handle = previewStore::acquireFromStorage(kId);
    TEST_ASSERT_FALSE(handle.valid);
    // ...and the orphan is gone from the card afterwards.
    TEST_ASSERT_FALSE(thumbExists(kId));
}

void testTierTwoMissesWhenNoThumbWasEverWritten() {
    writePhotoPlaceholder(kId);
    previewStore::Handle handle = previewStore::acquireFromStorage(kId);
    TEST_ASSERT_FALSE(handle.valid);
}

void setup() {
    delay(2000);
    UNITY_BEGIN();
    RUN_TEST(testPersistWritesThumbNextToNothingElse);
    RUN_TEST(testTierTwoRoundTripsTheSameBytes);
    RUN_TEST(testStaleThumbIsReplacedNotInherited);
    RUN_TEST(testOrphanThumbIsRefusedAndReaped);
    RUN_TEST(testTierTwoMissesWhenNoThumbWasEverWritten);
    UNITY_END();
}

void loop() {}
