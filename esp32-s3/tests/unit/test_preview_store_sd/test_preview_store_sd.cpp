#include <Arduino.h>
#include <SD_MMC.h>
#include <unity.h>

#include <array>
#include <cstdint>
#include <vector>

#include "ClockCodec.h"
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

// --- Gather write (storage::saveFileParts) ---------------------------------
//
// The capture path's EXIF insertion: SOI/APP0, then the APP1, then the rest of
// the frame, in ONE file, without touching the frame buffer.

namespace {

constexpr uint32_t kTakenAt = 1765625400;  // contract example, 2025-12-13T11:30:00Z

std::vector<uint8_t> readBack(const char* path) {
    std::vector<uint8_t> out;
    storage::SdLock guard;
    if (!guard.held()) return out;
    File f = SD_MMC.open(path, FILE_READ);
    if (!f) return out;
    out.resize(f.size());
    const int n = f.read(out.data(), out.size());
    f.close();
    out.resize(n > 0 ? static_cast<size_t>(n) : 0);
    return out;
}

bool fileExists(const char* path) {
    storage::SdLock guard;
    return guard.held() && SD_MMC.exists(path);
}

}  // namespace

void testSaveFilePartsGathersInOrder() {
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(kId, thumb, photo);
    uint8_t app1[cfg::EXIF_APP1_MAX];
    const size_t app1Len = clockCodec::buildExifApp1(kTakenAt, 60, app1, sizeof(app1));
    const size_t ins = clockCodec::exifInsertOffset(kJpeg64x48, sizeof(kJpeg64x48));
    TEST_ASSERT_EQUAL_UINT32(20, static_cast<uint32_t>(ins));
    const storage::Part parts[] = {{kJpeg64x48, ins},
                                   {nullptr, 0},  // zero-length parts are skipped
                                   {app1, app1Len},
                                   {kJpeg64x48 + ins, sizeof(kJpeg64x48) - ins}};
    TEST_ASSERT_TRUE(storage::saveFileParts(photo.data(), parts, 4));

    const std::vector<uint8_t> back = readBack(photo.data());
    TEST_ASSERT_EQUAL_UINT32(sizeof(kJpeg64x48) + app1Len, static_cast<uint32_t>(back.size()));
    TEST_ASSERT_EQUAL_HEX8_ARRAY(kJpeg64x48, back.data(), ins);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(app1, back.data() + ins, app1Len);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(kJpeg64x48 + ins, back.data() + ins + app1Len,
                                 sizeof(kJpeg64x48) - ins);
    uint32_t takenAt = 0;
    TEST_ASSERT_TRUE(clockCodec::findExifTakenAt(
        back.data(), back.size() < cfg::EXIF_SCAN_BYTES ? back.size() : cfg::EXIF_SCAN_BYTES,
        takenAt));
    TEST_ASSERT_EQUAL_UINT32(kTakenAt, takenAt);
}

void testSaveFilePartsRejectsHostilePartsBeforeTouchingTheCard() {
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(kId, thumb, photo);
    const storage::Part nullData[] = {{kJpeg64x48, 4}, {nullptr, 10}};
    const storage::Part allEmpty[] = {{kJpeg64x48, 0}, {nullptr, 0}};
    const storage::Part oversize[] = {{kJpeg64x48, cfg::MAX_JPEG_SIZE},
                                      {kJpeg64x48, cfg::EXIF_APP1_MAX + 1}};
    const storage::Part overflow[] = {{kJpeg64x48, 16}, {kJpeg64x48, SIZE_MAX}};
    TEST_ASSERT_FALSE(storage::saveFileParts(photo.data(), nullptr, 1));
    TEST_ASSERT_FALSE(storage::saveFileParts(photo.data(), nullData, 0));
    TEST_ASSERT_FALSE(storage::saveFileParts(nullptr, nullData, 2));
    TEST_ASSERT_FALSE(storage::saveFileParts(photo.data(), nullData, 2));
    TEST_ASSERT_FALSE(storage::saveFileParts(photo.data(), allEmpty, 2));
    TEST_ASSERT_FALSE(storage::saveFileParts(photo.data(), oversize, 2));
    TEST_ASSERT_FALSE(storage::saveFileParts(photo.data(), overflow, 2));
    TEST_ASSERT_FALSE(fileExists(photo.data()));
}

// saveFile() is now a one-part wrapper and keeps its own, tighter bound: a
// frame may not exceed MAX_JPEG_SIZE on its own; only the stamp rides above it.
void testSaveFileKeepsItsOwnBound() {
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(kId, thumb, photo);
    TEST_ASSERT_FALSE(storage::saveFile(photo.data(), kJpeg64x48, cfg::MAX_JPEG_SIZE + 1));
    TEST_ASSERT_FALSE(storage::saveFile(photo.data(), nullptr, 10));
    TEST_ASSERT_FALSE(storage::saveFile(photo.data(), kJpeg64x48, 0));
    TEST_ASSERT_FALSE(fileExists(photo.data()));
}

// --- Capture time through the thumb tier ------------------------------------

namespace {

std::vector<uint8_t> readThumb(uint32_t id) {
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(id, thumb, photo);
    return readBack(thumb.data());
}

}  // namespace

// A dated preview's thumb carries the photo's APP1, so tier 2 still reports
// X-Photo-Taken-At after a reboot or an LRU eviction.
void testDatedThumbCarriesExifThroughTierTwo() {
    writePhotoPlaceholder(kId);
    TEST_ASSERT_TRUE(previewStore::generate(kId, kJpeg64x48, sizeof(kJpeg64x48), kTakenAt, -300));
    previewStore::Handle fromRam = previewStore::acquire(kId);
    TEST_ASSERT_TRUE(fromRam.valid);
    const std::vector<uint8_t> ram(fromRam.data, fromRam.data + fromRam.len);
    previewStore::release(fromRam);
    TEST_ASSERT_TRUE(previewStore::persist(kId));

    const std::vector<uint8_t> file = readThumb(kId);
    TEST_ASSERT_EQUAL_UINT32(ram.size() + clockCodec::EXIF_APP1_SIZE,
                             static_cast<uint32_t>(file.size()));
    uint32_t fromFile = 0;
    TEST_ASSERT_TRUE(clockCodec::findExifTakenAt(file.data(), file.size(), fromFile));
    TEST_ASSERT_EQUAL_UINT32(kTakenAt, fromFile);
    // Everything but the inserted APP1 is the PSRAM preview, byte for byte.
    const size_t ins = clockCodec::exifInsertOffset(ram.data(), ram.size());
    TEST_ASSERT_EQUAL_HEX8_ARRAY(ram.data(), file.data(), ins);
    TEST_ASSERT_EQUAL_HEX8_ARRAY(ram.data() + ins, file.data() + ins + clockCodec::EXIF_APP1_SIZE,
                                 ram.size() - ins);

    previewStore::clearAll("test");
    previewStore::Handle fromSd = previewStore::acquireFromStorage(kId);
    TEST_ASSERT_TRUE(fromSd.valid);
    TEST_ASSERT_EQUAL_UINT32(kTakenAt, fromSd.takenAt);
    TEST_ASSERT_EQUAL_UINT32(file.size(), fromSd.len);
    previewStore::release(fromSd);
}

void testUndatedThumbHasNoExifAndNoTakenAt() {
    writePhotoPlaceholder(kId);
    TEST_ASSERT_TRUE(previewStore::generate(kId, kJpeg64x48, sizeof(kJpeg64x48)));
    TEST_ASSERT_TRUE(previewStore::persist(kId));
    const std::vector<uint8_t> file = readThumb(kId);
    uint32_t t = 0;
    TEST_ASSERT_FALSE(clockCodec::findExifTakenAt(file.data(), file.size(), t));
    previewStore::clearAll("test");
    previewStore::Handle fromSd = previewStore::acquireFromStorage(kId);
    TEST_ASSERT_TRUE(fromSd.valid);
    TEST_ASSERT_EQUAL_UINT32(0, fromSd.takenAt);
    previewStore::release(fromSd);
}

// A thumb whose APP1 is damaged (written by another tool, or a card a USB host
// scribbled on) is still served — just undated. Never an error.
void testCorruptThumbExifIsServedUndated() {
    writePhotoPlaceholder(kId);
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    pathsFor(kId, thumb, photo);
    uint8_t app1[cfg::EXIF_APP1_MAX];
    const size_t app1Len = clockCodec::buildExifApp1(kTakenAt, 60, app1, sizeof(app1));
    app1[10 + 4] = 0xFF;  // IFD0 offset -> far past the segment
    const storage::Part parts[] = {
        {kJpeg64x48, 20}, {app1, app1Len}, {kJpeg64x48 + 20, sizeof(kJpeg64x48) - 20}};
    TEST_ASSERT_TRUE(storage::saveFileParts(thumb.data(), parts, 3));
    previewStore::Handle fromSd = previewStore::acquireFromStorage(kId);
    TEST_ASSERT_TRUE(fromSd.valid);
    TEST_ASSERT_EQUAL_UINT32(0, fromSd.takenAt);
    previewStore::release(fromSd);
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
    RUN_TEST(testSaveFilePartsGathersInOrder);
    RUN_TEST(testSaveFilePartsRejectsHostilePartsBeforeTouchingTheCard);
    RUN_TEST(testSaveFileKeepsItsOwnBound);
    RUN_TEST(testDatedThumbCarriesExifThroughTierTwo);
    RUN_TEST(testUndatedThumbHasNoExifAndNoTakenAt);
    RUN_TEST(testCorruptThumbExifIsServedUndated);
    UNITY_END();
}

void loop() {}
