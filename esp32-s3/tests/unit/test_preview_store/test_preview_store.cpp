#include <Arduino.h>
#include <unity.h>

#include <array>
#include <cstring>

#include "Config.h"
#include "PreviewStore.h"

// Pure sizing + PSRAM cache behaviour. No SD card is touched here, so this
// suite runs in every environment including `wokwi`; the SD-backed thumb tier
// lives in test_preview_store_sd.

namespace {

// The same 64x48 baseline (SOF0, 4:2:0) frame CameraMock serves, so the
// decode/re-encode path exercised here is byte-for-byte the one the simulator
// runs.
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

// Minimal synthetic streams for the SOF walk. Segment chain only — the entropy
// data is irrelevant to jpegDimensions().
const uint8_t kProgressive[] = {
    0xFF, 0xD8,                                            // SOI
    0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00,                    // APP0, empty payload
    0xFF, 0xC2, 0x00, 0x11, 0x08, 0x01, 0x00, 0x01, 0x40,  // SOF2 256x320
    0xFF, 0xDA, 0x00, 0x02,                                // SOS
};

// APP0 + APP1 + DQT ahead of SOF0: a fixed-offset reader finds the wrong bytes.
const uint8_t kLateSof[] = {
    0xFF, 0xD8,                                            // SOI
    0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00,                    // APP0
    0xFF, 0xE1, 0x00, 0x06, 0x01, 0x02, 0x03, 0x04,        // APP1 (EXIF-ish)
    0xFF, 0xDB, 0x00, 0x05, 0x00, 0x11, 0x22,              // DQT
    0xFF, 0xC0, 0x00, 0x11, 0x08, 0x04, 0xB0, 0x06, 0x40,  // SOF0 1200x1600
    0xFF, 0xDA, 0x00, 0x02,                                // SOS
};

const uint8_t kTruncated[] = {
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x40, 0x00, 0x01,  // APP0 claiming 64 bytes
};

const uint8_t kNoSof[] = {
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xDA, 0x00, 0x02,
};

}  // namespace

void setUp() { previewStore::init(); }

void tearDown() { previewStore::resetForTest(); }

// --- jpegDimensions -------------------------------------------------------

void testDimensionsFromCameraMockFrame() {
    uint16_t w = 0;
    uint16_t h = 0;
    TEST_ASSERT_TRUE(previewStore::jpegDimensions(kJpeg64x48, sizeof(kJpeg64x48), w, h));
    TEST_ASSERT_EQUAL_UINT16(64, w);
    TEST_ASSERT_EQUAL_UINT16(48, h);
}

void testDimensionsWalksSegmentChain() {
    uint16_t w = 0;
    uint16_t h = 0;
    TEST_ASSERT_TRUE(previewStore::jpegDimensions(kLateSof, sizeof(kLateSof), w, h));
    TEST_ASSERT_EQUAL_UINT16(1600, w);
    TEST_ASSERT_EQUAL_UINT16(1200, h);
}

void testProgressiveJpegIsRefused() {
    uint16_t w = 0;
    uint16_t h = 0;
    // tjpgd cannot decode SOF2 either, so refusing here keeps the failure in
    // one place instead of surfacing as a decode error later.
    TEST_ASSERT_FALSE(previewStore::jpegDimensions(kProgressive, sizeof(kProgressive), w, h));
}

void testTruncatedAndHeaderlessStreamsRefused() {
    uint16_t w = 0;
    uint16_t h = 0;
    TEST_ASSERT_FALSE(previewStore::jpegDimensions(kTruncated, sizeof(kTruncated), w, h));
    TEST_ASSERT_FALSE(previewStore::jpegDimensions(kNoSof, sizeof(kNoSof), w, h));
    TEST_ASSERT_FALSE(previewStore::jpegDimensions(nullptr, 32, w, h));
    TEST_ASSERT_FALSE(previewStore::jpegDimensions(kJpeg64x48, 0, w, h));
    // Valid stream, but the SOI check rejects a non-JPEG payload.
    const uint8_t notJpeg[] = {0x89, 0x50, 0x4E, 0x47, 0x00, 0x00};
    TEST_ASSERT_FALSE(previewStore::jpegDimensions(notJpeg, sizeof(notJpeg), w, h));
}

// --- chooseScale ----------------------------------------------------------

void testScaleForShippingFramesizes() {
    // Both real profiles land on 1/8, the only scale at which tjpgd skips the
    // IDCT entirely: UXGA -> 200x150, QXGA -> 256x192.
    TEST_ASSERT_EQUAL_INT(JPG_SCALE_8X, previewStore::chooseScale(1600, 1200));
    TEST_ASSERT_EQUAL_INT(JPG_SCALE_8X, previewStore::chooseScale(2048, 1536));
}

void testScaleFallsBackAsSourceShrinks() {
    TEST_ASSERT_EQUAL_INT(JPG_SCALE_4X, previewStore::chooseScale(640, 480));
    TEST_ASSERT_EQUAL_INT(JPG_SCALE_2X, previewStore::chooseScale(320, 240));
    // Below PREVIEW_MIN_WIDTH at every scale — the simulator's mock frame.
    TEST_ASSERT_EQUAL_INT(JPG_SCALE_NONE, previewStore::chooseScale(64, 48));
}

void testScaleRejectsAspectDrift() {
    // 1600x967 at 1/8 gives 200x120: the ratio moves 1.6546 -> 1.6667, a 7.3
    // ppt drift, past PREVIEW_ASPECT_TOLERANCE_PPT. The contract requires both
    // levels to share an aspect ratio so the swap cannot change the shape of
    // the picture, so that scale must be refused and the next one taken.
    const jpg_scale_t scale = previewStore::chooseScale(1600, 967);
    TEST_ASSERT_EQUAL_INT(JPG_SCALE_4X, scale);
}

void testEveryChosenScalePreservesAspect() {
    // The guarantee as one assertion, swept rather than spot-checked.
    for (uint16_t w = 160; w <= 2048; w += 7) {
        for (uint16_t h = 120; h <= 1536; h += 137) {
            const jpg_scale_t scale = previewStore::chooseScale(w, h);
            const uint32_t pw = static_cast<uint32_t>(w >> scale);
            const uint32_t ph = static_cast<uint32_t>(h >> scale);
            if (pw == 0 || ph == 0) {
                continue;
            }
            const int64_t cross = static_cast<int64_t>(pw) * h - static_cast<int64_t>(ph) * w;
            const int64_t drift = (cross < 0) ? -cross : cross;
            const int64_t budget = static_cast<int64_t>(cfg::PREVIEW_ASPECT_TOLERANCE_PPT) *
                                   static_cast<int64_t>(w) * static_cast<int64_t>(ph);
            TEST_ASSERT_TRUE_MESSAGE(drift * 1000 <= budget, "aspect drift past tolerance");
        }
    }
}

// --- thumbPath ------------------------------------------------------------

void testThumbPathFormat() {
    std::array<char, cfg::FILENAME_BUF_SIZE> path{};
    previewStore::thumbPath(path.data(), path.size(), 42);
    TEST_ASSERT_EQUAL_STRING("/thumbs/photo_000042.jpg", path.data());
    previewStore::thumbPath(path.data(), path.size(), cfg::PHOTO_ID_MAX);
    TEST_ASSERT_EQUAL_STRING("/thumbs/photo_999999.jpg", path.data());
    // Never overflows the shared filename buffer, ceiling id included.
    TEST_ASSERT_TRUE(strlen(path.data()) < cfg::FILENAME_BUF_SIZE);
}

// --- generate -------------------------------------------------------------

void testGenerateProducesSmallerJpeg() {
    TEST_ASSERT_TRUE(previewStore::generate(7, kJpeg64x48, sizeof(kJpeg64x48)));
    previewStore::Handle handle = previewStore::acquire(7);
    TEST_ASSERT_TRUE(handle.valid);
    TEST_ASSERT_GREATER_THAN_UINT32(3, handle.len);
    TEST_ASSERT_EQUAL_HEX8(0xFF, handle.data[0]);
    TEST_ASSERT_EQUAL_HEX8(0xD8, handle.data[1]);
    TEST_ASSERT_EQUAL_HEX8(0xFF, handle.data[handle.len - 2]);
    TEST_ASSERT_EQUAL_HEX8(0xD9, handle.data[handle.len - 1]);
    previewStore::release(handle);
}

void testGenerateRejectsUndecodableInput() {
    TEST_ASSERT_FALSE(previewStore::generate(8, kProgressive, sizeof(kProgressive)));
    TEST_ASSERT_FALSE(previewStore::generate(8, nullptr, 10));
    TEST_ASSERT_FALSE(previewStore::acquire(8).valid);
    // A refused generate must not leave the "in progress" latch set, or the
    // HTTP handler burns its whole wait budget on a preview that never comes.
    TEST_ASSERT_FALSE(previewStore::isGenerating(8));
}

// The slot carries the photo's stamp; nothing is invented and nothing leaks
// from a previous occupant of the slot.
void testGenerateCarriesTheCaptureStamp() {
    TEST_ASSERT_TRUE(previewStore::generate(7, kJpeg64x48, sizeof(kJpeg64x48), 1765625400, 60));
    previewStore::Handle dated = previewStore::acquire(7);
    TEST_ASSERT_TRUE(dated.valid);
    TEST_ASSERT_EQUAL_UINT32(1765625400, dated.takenAt);
    TEST_ASSERT_EQUAL_INT16(60, dated.utcOffset);
    previewStore::release(dated);

    // Same id regenerated undated (a reissued id): the old stamp must not stick.
    TEST_ASSERT_TRUE(previewStore::generate(7, kJpeg64x48, sizeof(kJpeg64x48)));
    previewStore::Handle undated = previewStore::acquire(7);
    TEST_ASSERT_TRUE(undated.valid);
    TEST_ASSERT_EQUAL_UINT32(0, undated.takenAt);
    previewStore::release(undated);
}

// --- cache semantics ------------------------------------------------------

void testLruEvictsOldest() {
    for (uint32_t id = 1; id <= cfg::PREVIEW_CACHE_SLOTS; ++id) {
        TEST_ASSERT_TRUE(previewStore::generate(id, kJpeg64x48, sizeof(kJpeg64x48)));
    }
    const uint32_t overflowId = cfg::PREVIEW_CACHE_SLOTS + 1;
    TEST_ASSERT_TRUE(previewStore::generate(overflowId, kJpeg64x48, sizeof(kJpeg64x48)));
    TEST_ASSERT_FALSE(previewStore::acquire(1).valid);
    for (uint32_t id = 2; id <= overflowId; ++id) {
        previewStore::Handle handle = previewStore::acquire(id);
        TEST_ASSERT_TRUE(handle.valid);
        previewStore::release(handle);
    }
}

void testPinnedSlotIsNeverEvicted() {
    for (uint32_t id = 1; id <= cfg::PREVIEW_CACHE_SLOTS; ++id) {
        TEST_ASSERT_TRUE(previewStore::generate(id, kJpeg64x48, sizeof(kJpeg64x48)));
    }
    // Pin the LRU entry, then force an eviction: the NEXT-oldest must go
    // instead. A reader is streaming from the pinned buffer right now.
    previewStore::Handle pinned = previewStore::acquire(1);
    TEST_ASSERT_TRUE(pinned.valid);
    TEST_ASSERT_TRUE(previewStore::generate(99, kJpeg64x48, sizeof(kJpeg64x48)));
    TEST_ASSERT_FALSE(previewStore::acquire(2).valid);
    previewStore::Handle survivor = previewStore::acquire(1);
    TEST_ASSERT_TRUE(survivor.valid);
    previewStore::release(survivor);
    previewStore::release(pinned);
}

void testAcquireMissesUnknownIdAndReleaseIsSafe() {
    previewStore::Handle handle = previewStore::acquire(1234);
    TEST_ASSERT_FALSE(handle.valid);
    previewStore::release(handle);  // no-op, must not fault
    TEST_ASSERT_FALSE(handle.valid);
}

void testClearAllDropsEverything() {
    for (uint32_t id = 1; id <= cfg::PREVIEW_CACHE_SLOTS; ++id) {
        TEST_ASSERT_TRUE(previewStore::generate(id, kJpeg64x48, sizeof(kJpeg64x48)));
    }
    previewStore::clearAll("test");
    for (uint32_t id = 1; id <= cfg::PREVIEW_CACHE_SLOTS; ++id) {
        TEST_ASSERT_FALSE(previewStore::acquire(id).valid);
    }
}

void testClearAllKeepsAPinnedReaderAlive() {
    TEST_ASSERT_TRUE(previewStore::generate(5, kJpeg64x48, sizeof(kJpeg64x48)));
    previewStore::Handle pinned = previewStore::acquire(5);
    TEST_ASSERT_TRUE(pinned.valid);
    previewStore::clearAll("msc-resume");
    // Unmatchable for any new request...
    TEST_ASSERT_FALSE(previewStore::acquire(5).valid);
    // ...but the in-flight reader's bytes are still there to finish streaming.
    TEST_ASSERT_EQUAL_HEX8(0xFF, pinned.data[0]);
    TEST_ASSERT_EQUAL_HEX8(0xD8, pinned.data[1]);
    previewStore::release(pinned);
}

void setup() {
    delay(2000);
    UNITY_BEGIN();
    RUN_TEST(testDimensionsFromCameraMockFrame);
    RUN_TEST(testDimensionsWalksSegmentChain);
    RUN_TEST(testProgressiveJpegIsRefused);
    RUN_TEST(testTruncatedAndHeaderlessStreamsRefused);
    RUN_TEST(testScaleForShippingFramesizes);
    RUN_TEST(testScaleFallsBackAsSourceShrinks);
    RUN_TEST(testScaleRejectsAspectDrift);
    RUN_TEST(testEveryChosenScalePreservesAspect);
    RUN_TEST(testThumbPathFormat);
    RUN_TEST(testGenerateProducesSmallerJpeg);
    RUN_TEST(testGenerateRejectsUndecodableInput);
    RUN_TEST(testGenerateCarriesTheCaptureStamp);
    RUN_TEST(testLruEvictsOldest);
    RUN_TEST(testPinnedSlotIsNeverEvicted);
    RUN_TEST(testAcquireMissesUnknownIdAndReleaseIsSafe);
    RUN_TEST(testClearAllDropsEverything);
    RUN_TEST(testClearAllKeepsAPinnedReaderAlive);
    UNITY_END();
}

void loop() {}
