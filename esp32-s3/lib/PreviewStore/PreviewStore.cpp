#include "PreviewStore.h"

#include <Arduino.h>
#include <SD_MMC.h>
#include <esp_heap_caps.h>
#include <esp_task_wdt.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

#include <array>
#include <cctype>
#include <cstdlib>
#include <cstring>

#include "ClockCodec.h"
#include "Config.h"
#include "DeepSleep.h"
#include "Logger.h"
#include "Storage.h"
#include "img_converters.h"

namespace {

// One cached preview. `len == 0` means empty OR mid-fill: a reader must never
// match such a slot, which is what makes filling it safe with the metadata
// mutex released.
struct Slot {
    uint32_t id = 0;
    uint8_t* buf = nullptr;
    size_t cap = 0;
    size_t len = 0;
    uint32_t lastUsed = 0;
    uint32_t takenAt = 0;  // 0 = undated
    int16_t utcOffset = 0;
    uint8_t pins = 0;
    // Claimed and being written RIGHT NOW, with the metadata mutex released.
    // `len == 0` alone does not protect it: an empty slot and a half-filled one
    // look identical to the claim scan, so without this a Core-0
    // acquireFromStorage() could hand the same buffer to a Core-1 generate()
    // that is already writing into it.
    bool filling = false;
};

Slot s_slots[cfg::PREVIEW_CACHE_SLOTS];
SemaphoreHandle_t s_lock = nullptr;

// RGB565 intermediate. Allocated once on the first capture and retained for the
// life of the device: a 60-98 KB allocate/free on every capture is the worst
// thing this feature could do to the PSRAM heap, and esp_camera needs that heap
// unfragmented for its framebuffer.
uint8_t* s_rgb = nullptr;
size_t s_rgbCap = 0;

// Written on the Core-1 photo task, read on loopTask — must not be cached in a
// register. 0 = idle.
volatile uint32_t s_generatingId = 0;

// Guards the slot table ONLY. Never held across a decode, an SD operation or a
// socket write; reader safety comes from pinning instead. Lock ordering where
// both are held is SdLock -> MetaLock (see acquireFromStorage); nothing takes
// them the other way round.
class MetaLock {
   public:
    MetaLock() : held_(take()) {}
    ~MetaLock() {
        if (held_ && s_lock != nullptr) {
            xSemaphoreGive(s_lock);
        }
    }
    MetaLock(const MetaLock&) = delete;
    MetaLock& operator=(const MetaLock&) = delete;
    bool held() const { return held_; }

   private:
    static bool take() {
        if (s_lock == nullptr) {
            // init() not reached yet (single-threaded setup) or the alloc
            // failed — there is nothing to contend with either way.
            return true;
        }
        return xSemaphoreTake(s_lock, pdMS_TO_TICKS(cfg::PREVIEW_LOCK_TIMEOUT_MS)) == pdTRUE;
    }
    bool held_;
};

// Publishes "Core 1 is producing a preview for this id" for the whole scope and
// clears it on EVERY return path. A leaked value costs an HTTP client the whole
// HTTP_PREVIEW_WAIT_TIMEOUT_MS, so this is not left to discipline.
class GeneratingGuard {
   public:
    explicit GeneratingGuard(uint32_t id) { s_generatingId = id; }
    ~GeneratingGuard() { s_generatingId = 0; }
    GeneratingGuard(const GeneratingGuard&) = delete;
    GeneratingGuard& operator=(const GeneratingGuard&) = delete;
};

struct EncodeCtx {
    uint8_t* buf;
    size_t cap;
    size_t len;
    bool overflow;
};

// jpg_out_cb. Returning short aborts the encoder, which is how the size cap is
// enforced DURING the encode rather than after it.
size_t encodeAppend(void* arg, size_t index, const void* data, size_t len) {
    EncodeCtx* ctx = static_cast<EncodeCtx*>(arg);
    if (len == 0 || data == nullptr) {
        return len;  // jpge's end-of-stream probe
    }
    if (index > ctx->cap || len > ctx->cap - index) {
        ctx->overflow = true;
        return 0;
    }
    memcpy(ctx->buf + index, data, len);
    if (index + len > ctx->len) {
        ctx->len = index + len;
    }
    return len;
}

bool ensureRgbBuffer(size_t needed) {
    if (s_rgb != nullptr && s_rgbCap >= needed) {
        return true;
    }
    if (s_rgb != nullptr) {
        heap_caps_free(s_rgb);
        s_rgb = nullptr;
        s_rgbCap = 0;
    }
    uint8_t* buf =
        static_cast<uint8_t*>(heap_caps_malloc(needed, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (buf == nullptr && needed <= cfg::PREVIEW_INTERNAL_FALLBACK_MAX) {
        // No PSRAM (the `wokwi` env). Only ever taken for a tiny frame — real
        // hardware needs 60-98 KB, far above the cap, so a board with PSRAM
        // missing or mis-strapped skips the preview instead of exhausting the
        // internal heap.
        buf = static_cast<uint8_t*>(heap_caps_malloc(needed, MALLOC_CAP_8BIT));
    }
    if (buf == nullptr) {
        LOG_WARNING(TAG_CAM, "[PREVIEW] rgb buffer alloc failed (%zu bytes)", needed);
        return false;
    }
    s_rgb = buf;
    s_rgbCap = needed;
    return true;
}

// Slot buffers are allocated once and REUSED IN PLACE — never freed on
// eviction, only overwritten. Total PSRAM allocations for the whole feature are
// 1 + PREVIEW_CACHE_SLOTS, all in the first few captures of a session.
bool ensureSlotBuffer(Slot& slot) {
    if (slot.buf != nullptr) {
        return true;
    }
    uint8_t* buf = static_cast<uint8_t*>(
        heap_caps_malloc(cfg::PREVIEW_MAX_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    size_t cap = cfg::PREVIEW_MAX_BYTES;
    if (buf == nullptr) {
        cap = cfg::PREVIEW_INTERNAL_FALLBACK_MAX;
        buf = static_cast<uint8_t*>(heap_caps_malloc(cap, MALLOC_CAP_8BIT));
    }
    if (buf == nullptr) {
        LOG_WARNING(TAG_CAM, "[PREVIEW] slot alloc failed");
        return false;
    }
    slot.buf = buf;
    slot.cap = cap;
    return true;
}

// Claim a slot for `id` and mark it mid-fill. Prefers the slot already holding
// this id, then an empty one, then the oldest UNPINNED one. A pinned slot is
// never chosen: a reader is streaming from its buffer right now.
int claimSlot(uint32_t id) {
    MetaLock lock;
    if (!lock.held()) {
        LOG_WARNING(TAG_CAM, "[PREVIEW] cache lock busy");
        return -1;
    }
    int chosen = -1;
    for (size_t i = 0; i < cfg::PREVIEW_CACHE_SLOTS; ++i) {
        if (!s_slots[i].filling && s_slots[i].pins == 0 && s_slots[i].len != 0 &&
            s_slots[i].id == id) {
            chosen = static_cast<int>(i);
            break;
        }
    }
    if (chosen < 0) {
        for (size_t i = 0; i < cfg::PREVIEW_CACHE_SLOTS; ++i) {
            if (!s_slots[i].filling && s_slots[i].pins == 0 && s_slots[i].len == 0) {
                chosen = static_cast<int>(i);
                break;
            }
        }
    }
    if (chosen < 0) {
        uint32_t oldest = 0;
        for (size_t i = 0; i < cfg::PREVIEW_CACHE_SLOTS; ++i) {
            if (s_slots[i].filling || s_slots[i].pins != 0) {
                continue;
            }
            if (chosen < 0 || s_slots[i].lastUsed < oldest) {
                oldest = s_slots[i].lastUsed;
                chosen = static_cast<int>(i);
            }
        }
    }
    if (chosen < 0) {
        LOG_WARNING(TAG_CAM, "[PREVIEW] cache full — every slot pinned or filling");
        return -1;
    }
    if (!ensureSlotBuffer(s_slots[chosen])) {
        return -1;
    }
    s_slots[chosen].id = id;
    s_slots[chosen].len = 0;  // mid-fill: a concurrent acquire misses cleanly
    s_slots[chosen].filling = true;
    s_slots[chosen].lastUsed = millis();
    return chosen;
}

// Abandon a claim: the fill failed, so the slot returns to empty and reusable.
// MUST run on every path out of a claim that does not commit, or the slot stays
// reserved for the rest of the session.
void abandonSlot(int index) {
    MetaLock lock;
    if (!lock.held()) {
        return;
    }
    s_slots[index].filling = false;
    s_slots[index].id = 0;
    s_slots[index].len = 0;
}

// RAII over a claimed slot: keep() on success, otherwise the destructor
// abandons it. There are several exits between claim and commit, and a leaked
// reservation is invisible until the cache silently stops accepting entries.
class SlotFill {
   public:
    explicit SlotFill(int index) : index_(index) {}
    ~SlotFill() {
        if (index_ >= 0) {
            abandonSlot(index_);
        }
    }
    SlotFill(const SlotFill&) = delete;
    SlotFill& operator=(const SlotFill&) = delete;
    void keep() { index_ = -1; }

   private:
    int index_;
};

bool commitSlot(int index, size_t len, uint32_t takenAt, int16_t utcOffset) {
    MetaLock lock;
    if (!lock.held()) {
        LOG_WARNING(TAG_CAM, "[PREVIEW] cache lock busy at commit — preview dropped");
        return false;
    }
    s_slots[index].takenAt = takenAt;
    s_slots[index].utcOffset = utcOffset;
    s_slots[index].len = len;
    s_slots[index].filling = false;
    s_slots[index].lastUsed = millis();
    return true;
}

// Relative drift of the preview's aspect ratio from the source's, in parts per
// thousand: |pw*h - ph*w| / (w*ph).
// jpg2rgb565() writes each pixel low byte first — little-endian, the order an
// SPI LCD wants. fmt2jpg()/fmt2jpg_cb() read PIXFORMAT_RGB565 the other way,
// as (src[0] << 8) | src[1]. Handing one straight to the other swaps most of
// red with most of blue and splits green across the byte boundary, so a
// neutral grey encodes as saturated magenta while the luminance structure
// survives — the picture looks right and the colours look psychedelic.
// Swapping in place is the whole fix: ~49k 16-bit swaps at QXGA/8, well under
// a millisecond, and no extra buffer.
void swapRgb565ByteOrder(uint8_t* buf, size_t pixels) {
    auto* words = reinterpret_cast<uint16_t*>(buf);
    for (size_t i = 0; i < pixels; ++i) {
        words[i] = __builtin_bswap16(words[i]);
    }
}

bool aspectWithinTolerance(uint16_t w, uint16_t h, uint16_t pw, uint16_t ph) {
    if (pw == 0 || ph == 0) {
        return false;
    }
    const int64_t cross = static_cast<int64_t>(pw) * h - static_cast<int64_t>(ph) * w;
    const int64_t drift = (cross < 0) ? -cross : cross;
    const int64_t budget = static_cast<int64_t>(cfg::PREVIEW_ASPECT_TOLERANCE_PPT) *
                           static_cast<int64_t>(w) * static_cast<int64_t>(ph);
    return drift * 1000 <= budget;
}

}  // namespace

// cppcheck-suppress unusedFunction
void previewStore::init() {
    if (s_lock != nullptr) {
        return;
    }
    s_lock = xSemaphoreCreateMutex();
    if (s_lock == nullptr) {
        LOG_ERROR(TAG_CAM, "[PREVIEW] metadata mutex alloc failed");
    }
}

bool previewStore::jpegDimensions(const uint8_t* jpeg, size_t len, uint16_t& outW, uint16_t& outH) {
    if (jpeg == nullptr || len < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8) {
        return false;  // no SOI
    }
    // Walk the segment chain. A camera stream puts APPn / DQT / DRI before
    // SOF0, so a fixed offset would find the wrong bytes.
    size_t i = 2;
    while (i + 3 < len) {
        if (jpeg[i] != 0xFF) {
            ++i;  // fill byte / desync — resynchronise on the next marker
            continue;
        }
        const uint8_t marker = jpeg[i + 1];
        if (marker == 0xFF || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD8)) {
            i += 2;  // standalone marker, no length field
            continue;
        }
        if (marker == 0xDA || marker == 0xD9) {
            return false;  // reached the scan / end without an SOF
        }
        const size_t segLen = (static_cast<size_t>(jpeg[i + 2]) << 8) | jpeg[i + 3];
        if (segLen < 2 || segLen > len - i - 2) {
            return false;
        }
        // C0 = baseline, C1 = extended sequential — the two tjpgd decodes.
        if (marker == 0xC0 || marker == 0xC1) {
            if (segLen < 7) {
                return false;
            }
            outH = static_cast<uint16_t>((static_cast<uint16_t>(jpeg[i + 5]) << 8) | jpeg[i + 6]);
            outW = static_cast<uint16_t>((static_cast<uint16_t>(jpeg[i + 7]) << 8) | jpeg[i + 8]);
            return outW > 0 && outH > 0;
        }
        // Any other SOF in the C0..CF block (C2 progressive, lossless,
        // arithmetic) is refused here rather than failing later inside tjpgd,
        // which cannot decode them either. C4/C8/CC are DHT/JPG/DAC, not SOFs.
        if (marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 &&
            marker != 0xCC) {
            return false;
        }
        i += 2 + segLen;
    }
    return false;
}

jpg_scale_t previewStore::chooseScale(uint16_t srcWidth, uint16_t srcHeight) {
    // jpg_scale_t is the shift count: NONE=0, 2X=1, 4X=2, 8X=3.
    static const jpg_scale_t kScales[] = {JPG_SCALE_8X, JPG_SCALE_4X, JPG_SCALE_2X};
    for (size_t i = 0; i < sizeof(kScales) / sizeof(kScales[0]); ++i) {
        const jpg_scale_t scale = kScales[i];
        const uint16_t pw = static_cast<uint16_t>(srcWidth >> scale);
        const uint16_t ph = static_cast<uint16_t>(srcHeight >> scale);
        if (pw < cfg::PREVIEW_MIN_WIDTH) {
            continue;
        }
        if (!aspectWithinTolerance(srcWidth, srcHeight, pw, ph)) {
            // The contract requires both levels to share an aspect ratio so the
            // swap cannot change the shape of the picture. Exact for both
            // shipping framesizes; enforced rather than assumed so a future
            // PHOTO_FRAMESIZE cannot introduce a silent layout shift.
            continue;
        }
        return scale;
    }
    return JPG_SCALE_NONE;
}

void previewStore::thumbPath(char* buffer, size_t bufferSize, uint32_t id) {
    snprintf(buffer, bufferSize, "%s/photo_%06lu.jpg", cfg::PREVIEW_DIR,
             static_cast<unsigned long>(id));
}

bool previewStore::generate(uint32_t id, const uint8_t* jpeg, size_t len, uint32_t takenAt,
                            int16_t utcOffset) {
    if (jpeg == nullptr || len == 0) {
        return false;
    }
    uint16_t w = 0;
    uint16_t h = 0;
    if (!jpegDimensions(jpeg, len, w, h)) {
        LOG_WARNING(TAG_CAM, "[PREVIEW] no usable SOF marker — photo %u has no preview",
                    static_cast<unsigned int>(id));
        return false;
    }
    const jpg_scale_t scale = chooseScale(w, h);
    const uint16_t pw = static_cast<uint16_t>(w >> scale);
    const uint16_t ph = static_cast<uint16_t>(h >> scale);
    if (pw == 0 || ph == 0) {
        return false;
    }
    // ALLOCATE from the MCU-aligned dimensions — tjpgd's writer emits whole MCU
    // rows, so sizing to the exact pixel count is a one-row overrun on a
    // non-multiple-of-16 mode. ENCODE at pw x ph: encoding the padded size
    // would bake the padding into the image and change its shape.
    const size_t allocW = static_cast<size_t>((w + 15u) & ~15u) >> scale;
    const size_t allocH = static_cast<size_t>((h + 7u) & ~7u) >> scale;
    if (!ensureRgbBuffer(allocW * allocH * 2u)) {
        return false;
    }

    GeneratingGuard generating(id);

    const uint32_t startMs = millis();
    if (!jpg2rgb565(jpeg, len, s_rgb, scale)) {
        LOG_WARNING(TAG_CAM, "[PREVIEW] decode failed for photo %u", static_cast<unsigned int>(id));
        return false;
    }
    // The decoder and the encoder disagree on RGB565 byte order; reconcile them
    // before the encoder reads the buffer. Covers the whole decoded region, so
    // it stays correct if the MCU-aligned size ever exceeds the encoded size.
    swapRgb565ByteOrder(s_rgb, allocW * allocH);
    const uint32_t decodedMs = millis();

    const int slotIndex = claimSlot(id);
    if (slotIndex < 0) {
        return false;
    }
    SlotFill fill(slotIndex);
    EncodeCtx ctx{s_slots[slotIndex].buf, s_slots[slotIndex].cap, 0, false};
    const bool encoded =
        fmt2jpg_cb(s_rgb, static_cast<size_t>(pw) * static_cast<size_t>(ph) * 2u, pw, ph,
                   PIXFORMAT_RGB565, cfg::PREVIEW_JPEG_QUALITY, encodeAppend, &ctx);
    const uint32_t encodedMs = millis();

    if (!encoded || ctx.len == 0) {
        if (ctx.overflow) {
            LOG_WARNING(TAG_CAM, "[PREVIEW] encode exceeded %zu bytes — dropped",
                        s_slots[slotIndex].cap);
        } else {
            LOG_WARNING(TAG_CAM, "[PREVIEW] encode failed for photo %u",
                        static_cast<unsigned int>(id));
        }
        return false;  // ~SlotFill returns the slot to the free pool
    }
    if (!commitSlot(slotIndex, ctx.len, takenAt, utcOffset)) {
        return false;
    }
    fill.keep();
    LOG_INFO(
        TAG_CAM, "[PREVIEW] %u: %ux%u -> %ux%u (1/%u), %zu bytes, decode %lu ms, encode %lu ms",
        static_cast<unsigned int>(id), static_cast<unsigned int>(w), static_cast<unsigned int>(h),
        static_cast<unsigned int>(pw), static_cast<unsigned int>(ph), 1u << scale, ctx.len,
        static_cast<unsigned long>(decodedMs - startMs),
        static_cast<unsigned long>(encodedMs - decodedMs));
    return true;
}

bool previewStore::persist(uint32_t id) {
#if PHOTO_PREVIEW_PERSIST
    Handle handle = acquire(id);
    if (!handle.valid) {
        return false;
    }
    std::array<char, cfg::FILENAME_BUF_SIZE> path{};
    thumbPath(path.data(), path.size(), id);

    // Remove first. FILE_WRITE truncates anyway, but a write that fails part
    // way would leave a short file that tier 2 would happily serve; removing up
    // front means a failure leaves nothing at all behind.
    {
        storage::SdLock guard;
        if (guard.held() && SD_MMC.exists(path.data())) {
            SD_MMC.remove(path.data());
        }
    }

    // A dated photo's thumb carries the SAME APP1 (same instant, same offset),
    // so tier 2 can report the capture time after a reboot or LRU eviction
    // without opening the full photo. Undated -> no APP1, exactly like the
    // photo itself.
    std::array<uint8_t, cfg::EXIF_APP1_MAX> app1{};
    size_t app1Len = 0;
    const size_t insertAt =
        handle.takenAt != 0 ? clockCodec::exifInsertOffset(handle.data, handle.len) : 0;
    if (insertAt != 0) {
        app1Len =
            clockCodec::buildExifApp1(handle.takenAt, handle.utcOffset, app1.data(), app1.size());
    }

    const uint32_t startMs = millis();
    bool ok = false;
    if (app1Len > 0) {
        const storage::Part parts[] = {{handle.data, insertAt},
                                       {app1.data(), app1Len},
                                       {handle.data + insertAt, handle.len - insertAt}};
        ok = storage::saveFileParts(path.data(), parts, sizeof(parts) / sizeof(parts[0]));
    } else {
        ok = storage::saveFile(path.data(), handle.data, handle.len);
    }
    if (ok) {
        LOG_INFO(TAG_CAM, "[PREVIEW] %u: thumb %s written (%zu bytes, %lu ms)",
                 static_cast<unsigned int>(id), path.data(), handle.len + app1Len,
                 static_cast<unsigned long>(millis() - startMs));
    } else {
        storage::SdLock guard;
        if (guard.held() && SD_MMC.exists(path.data())) {
            SD_MMC.remove(path.data());
        }
        LOG_WARNING(TAG_CAM, "[PREVIEW] thumb write failed for %u", static_cast<unsigned int>(id));
    }
    release(handle);
    return ok;
#else
    (void)id;
    return false;
#endif
}

previewStore::Handle previewStore::acquire(uint32_t id) {
    Handle handle;
    MetaLock lock;
    if (!lock.held()) {
        return handle;
    }
    for (size_t i = 0; i < cfg::PREVIEW_CACHE_SLOTS; ++i) {
        if (s_slots[i].len == 0 || s_slots[i].id != id) {
            continue;
        }
        if (s_slots[i].pins == UINT8_MAX) {
            break;  // implausible; refuse rather than wrap the pin count
        }
        ++s_slots[i].pins;
        s_slots[i].lastUsed = millis();
        handle.data = s_slots[i].buf;
        handle.len = s_slots[i].len;
        handle.id = id;
        handle.takenAt = s_slots[i].takenAt;
        handle.utcOffset = s_slots[i].utcOffset;
        handle.slot = static_cast<int>(i);
        handle.valid = true;
        break;
    }
    return handle;
}

// cppcheck-suppress unusedFunction
previewStore::Handle previewStore::acquireFromStorage(uint32_t id) {
    Handle handle;
#if PHOTO_PREVIEW_PERSIST
    // Fails fast when the card is absent or suspended for USB MSC — tier 1 has
    // already had its chance, so that simply means "no preview", not an error.
    if (!storage::ensureMounted()) {
        return handle;
    }
    std::array<char, cfg::FILENAME_BUF_SIZE> thumb{};
    std::array<char, cfg::FILENAME_BUF_SIZE> photo{};
    thumbPath(thumb.data(), thumb.size(), id);
    deepsleep::generateFilename(photo.data(), photo.size(), static_cast<int32_t>(id));

    int slotIndex = -1;
    size_t fileLen = 0;
    {
        storage::SdLock guard;
        if (!guard.held()) {
            return handle;
        }
        if (!SD_MMC.exists(thumb.data())) {
            return handle;
        }
        // A derived file must never outlive the photo it came from. If the
        // photo is gone the thumb is an orphan: reap it and report a miss, so
        // the request falls through to the full path and gets the same 404 the
        // endpoint gives today for a photo that does not exist.
        if (!SD_MMC.exists(photo.data())) {
            SD_MMC.remove(thumb.data());
            LOG_INFO(TAG_HTTP, "Preview %u: reaped orphan thumb", static_cast<unsigned int>(id));
            return handle;
        }
        File file = SD_MMC.open(thumb.data(), FILE_READ);
        if (!file) {
            return handle;
        }
        fileLen = file.size();
        if (fileLen == 0 || fileLen > cfg::PREVIEW_MAX_BYTES) {
            file.close();
            return handle;
        }
        slotIndex = claimSlot(id);
        if (slotIndex < 0) {
            file.close();
            return handle;
        }
        SlotFill fill(slotIndex);
        if (fileLen > s_slots[slotIndex].cap) {
            file.close();
            return handle;
        }
        const int read = file.read(s_slots[slotIndex].buf, fileLen);
        file.close();
        if (read < 0 || static_cast<size_t>(read) != fileLen) {
            return handle;
        }
        // Parsed from the bytes already in the slot: no extra SD read. A thumb
        // written before this feature, or one whose APP1 is damaged, simply
        // reads as undated — never an error.
        uint32_t takenAt = 0;
        if (!clockCodec::findExifTakenAt(
                s_slots[slotIndex].buf,
                fileLen < cfg::EXIF_SCAN_BYTES ? fileLen : cfg::EXIF_SCAN_BYTES, takenAt)) {
            takenAt = 0;
        }
        // The offset is not needed past this point: a tier-2 slot is only ever
        // served, never persisted again.
        if (!commitSlot(slotIndex, fileLen, takenAt, 0)) {
            return handle;
        }
        fill.keep();
    }
    handle = acquire(id);
    if (handle.valid) {
        LOG_INFO(TAG_HTTP, "Preview %u served from thumb", static_cast<unsigned int>(id));
    }
#else
    (void)id;
#endif
    return handle;
}

void previewStore::release(Handle& handle) {
    if (!handle.valid || handle.slot < 0 ||
        static_cast<size_t>(handle.slot) >= cfg::PREVIEW_CACHE_SLOTS) {
        return;
    }
    {
        MetaLock lock;
        if (lock.held() && s_slots[handle.slot].pins > 0) {
            --s_slots[handle.slot].pins;
        }
    }
    handle = Handle{};
}

bool previewStore::isGenerating(uint32_t id) { return id != 0 && s_generatingId == id; }

// cppcheck-suppress unusedFunction
bool previewStore::waitFor(uint32_t id, uint32_t timeoutMs) {
    const uint32_t start = millis();
    while (isGenerating(id) && (millis() - start) < timeoutMs) {
        // Bounded, legitimate block on loopTask — feed the 30 s task watchdog
        // exactly as the capture rendezvous and waitForIdle() do.
        (void)esp_task_wdt_reset();
        delay(cfg::HTTP_PREVIEW_WAIT_POLL_MS);
    }
    MetaLock lock;
    if (!lock.held()) {
        return false;
    }
    for (size_t i = 0; i < cfg::PREVIEW_CACHE_SLOTS; ++i) {
        if (s_slots[i].len != 0 && s_slots[i].id == id) {
            return true;
        }
    }
    return false;
}

// cppcheck-suppress unusedFunction
void previewStore::clearAll(const char* reason) {
    MetaLock lock;
    if (!lock.held()) {
        LOG_WARNING(TAG_CAM, "[PREVIEW] cache lock busy — not cleared");
        return;
    }
    unsigned int dropped = 0;
    for (size_t i = 0; i < cfg::PREVIEW_CACHE_SLOTS; ++i) {
        if (s_slots[i].filling) {
            // Mid-fill on the other core. Leave the reservation alone: its
            // owner commits into a slot nothing can match yet, and a preview
            // being derived from the photo right now is not stale by
            // definition.
            continue;
        }
        if (s_slots[i].len == 0 && s_slots[i].id == 0) {
            continue;
        }
        ++dropped;
        // A PINNED slot is made unmatchable rather than freed: a reader is
        // streaming from its buffer right now, and its Handle carries its own
        // copy of the pointer and length. The buffer is reused once the reader
        // releases it.
        s_slots[i].id = 0;
        s_slots[i].len = 0;
        s_slots[i].lastUsed = 0;
    }
    if (dropped > 0) {
        LOG_INFO(TAG_CAM, "[PREVIEW] cache cleared (%s), %u entries dropped",
                 reason != nullptr ? reason : "?", dropped);
    }
}

// `photo_<6 digits>.jpg` in the thumb directory → the photo id it derives from.
// Same shape `thumbPath` writes, read back.
static bool thumbIdFromEntryName(const char* name, uint32_t& outId) {
    const char* base = strrchr(name, '/');
    base = (base != nullptr) ? (base + 1) : name;
    constexpr size_t kNameLen = 6 + 6 + 4;  // photo_ + digits + .jpg
    if (strlen(base) != kNameLen || strncmp(base, "photo_", 6) != 0 ||
        strcmp(base + 12, ".jpg") != 0) {
        return false;
    }
    char digits[7] = {};
    memcpy(digits, base + 6, 6);
    for (size_t i = 0; i < 6; ++i) {
        if (isdigit(static_cast<unsigned char>(digits[i])) == 0) {
            return false;
        }
    }
    outId = static_cast<uint32_t>(strtoul(digits, nullptr, 10));
    return true;
}

void previewStore::evictBelow(uint32_t before) {
    if (before == 0) {
        return;
    }

    // Cache slots first, and under the meta lock like every other slot walk.
    // Doing the card first would leave a window where a reader matched a slot
    // whose thumb had just been deleted.
    {
        MetaLock lock;
        if (!lock.held()) {
            LOG_WARNING(TAG_CAM, "[PREVIEW] cache lock busy — slots not evicted");
        } else {
            for (size_t i = 0; i < cfg::PREVIEW_CACHE_SLOTS; ++i) {
                if (s_slots[i].filling || s_slots[i].id == 0 || s_slots[i].id >= before) {
                    // A mid-fill reservation belongs to the other core and its
                    // photo is by definition not being released — the release
                    // only covers ids the phone has already collected.
                    continue;
                }
                // Unmatchable rather than freed, exactly as clearAll does: a
                // reader may be streaming from this buffer right now and holds
                // its own pointer and length.
                s_slots[i].id = 0;
                s_slots[i].len = 0;
                s_slots[i].lastUsed = 0;
            }
        }
    }

    if (storage::isSuspended() || !storage::ensureMounted()) {
        return;
    }
    storage::SdLock sdGuard;
    if (!sdGuard.held()) {
        LOG_WARNING(TAG_CAM, "[PREVIEW] SD bus busy — thumbs not evicted");
        return;
    }
    // One directory walk, not one `exists()` per candidate id: `before` grows
    // with the counter, so probing every id below it would cost hundreds of
    // card round trips today and thousands later, to find a handful of files.
    File dir = SD_MMC.open(cfg::PREVIEW_DIR);
    if (!dir || !dir.isDirectory()) {
        return;
    }
    std::array<uint32_t, cfg::PHOTO_RELEASE_BATCH_MAX> doomed{};
    size_t count = 0;
    while (count < doomed.size()) {
        File entry = dir.openNextFile();
        if (!entry) {
            break;
        }
        uint32_t id = 0;
        if (thumbIdFromEntryName(entry.name(), id) && id < before) {
            doomed[count] = id;
            ++count;
        }
        entry.close();
    }
    dir.close();

    // Collected first, removed after: deleting while walking the same handle
    // is undefined on FAT.
    std::array<char, cfg::FILENAME_BUF_SIZE> path{};
    unsigned int dropped = 0;
    for (size_t i = 0; i < count; ++i) {
        previewStore::thumbPath(path.data(), path.size(), doomed[i]);
        if (SD_MMC.remove(path.data())) {
            ++dropped;
        }
    }
    if (dropped > 0) {
        LOG_INFO(TAG_CAM, "[PREVIEW] %u thumbs evicted below %u", dropped,
                 static_cast<unsigned int>(before));
    }
}

// cppcheck-suppress unusedFunction
void previewStore::resetForTest() {
    MetaLock lock;
    for (size_t i = 0; i < cfg::PREVIEW_CACHE_SLOTS; ++i) {
        if (s_slots[i].buf != nullptr) {
            heap_caps_free(s_slots[i].buf);
        }
        s_slots[i] = Slot{};
    }
    if (s_rgb != nullptr) {
        heap_caps_free(s_rgb);
        s_rgb = nullptr;
        s_rgbCap = 0;
    }
    s_generatingId = 0;
}
