#ifndef PREVIEW_STORE_H
#define PREVIEW_STORE_H

#include <cstddef>
#include <cstdint>

#include "esp_jpg_decode.h"  // jpg_scale_t

// Low-detail JPEG previews of stored photos.
//
// A preview is produced by downscaling the ARCHIVED frame the camera already
// handed us — never by taking a second exposure. That is a contract guarantee,
// not an implementation preference: a second grab lands a few hundred
// milliseconds later with independently re-converged exposure and white
// balance, so the app's preview->full cross-fade would show both a subject
// jump and a luminance step.
//
// Three tiers serve a preview, in order: the PSRAM LRU here, the thumb file
// under cfg::PREVIEW_DIR, and (on a miss) the full photo. A miss is never an
// error.
//
// Threading: generate()/persist() run ONLY on the Core-1 photo task;
// acquire()/acquireFromStorage()/release()/isGenerating()/waitFor() run ONLY on
// loopTask (Core 0). The metadata mutex guards the slot table and is never held
// across a decode, an SD operation or a socket write — reader safety comes from
// pinning instead.
namespace previewStore {

// A pinned reference to a cached preview. While `valid`, `data` is guaranteed
// alive: nothing frees or overwrites a slot whose pin count is non-zero.
struct Handle {
    const uint8_t* data = nullptr;
    size_t len = 0;
    uint32_t id = 0;
    // The photo's capture instant (UTC epoch seconds), 0 when undated. Feeds
    // `X-Photo-Taken-At` on the preview responses; the same value as the full
    // photo's EXIF because both come from the same Core-1 stamp.
    uint32_t takenAt = 0;
    int16_t utcOffset = 0;
    int slot = -1;
    bool valid = false;
};

// PURE. Width/height from a baseline JPEG's SOFn marker, by walking the segment
// chain (not a fixed offset — APPn/DQT/DRI segments precede SOF0 in a camera
// stream). False on a truncated stream, a missing SOF, or a progressive stream
// (SOF2), which tjpgd cannot decode either.
bool jpegDimensions(const uint8_t* jpeg, size_t len, uint16_t& outW, uint16_t& outH);

// PURE. Largest scale whose output width still reaches cfg::PREVIEW_MIN_WIDTH
// AND whose integer-divided output preserves the source aspect ratio to within
// cfg::PREVIEW_ASPECT_TOLERANCE_PPT. JPG_SCALE_NONE when nothing else
// qualifies.
jpg_scale_t chooseScale(uint16_t srcWidth, uint16_t srcHeight);

// PURE. "<PREVIEW_DIR>/photo_<NNNNNN>.jpg" into a caller buffer.
void thumbPath(char* buffer, size_t bufferSize, uint32_t id);

// Create the metadata mutex. Call once from setup(), single-threaded stage,
// before any task can contend — lazy creation from two cores would race.
void init();

// CORE 1 ONLY. Decode -> downscale -> re-encode -> insert into the PSRAM LRU.
// False (logged) simply means this photo has no cached preview. `takenAt` /
// `utcOffset` are the photo's own stamp (0 = undated); they ride in the slot
// and are written into the thumb's EXIF by persist().
bool generate(uint32_t id, const uint8_t* jpeg, size_t len, uint32_t takenAt = 0,
              int16_t utcOffset = 0);

// CORE 1 ONLY. Write the cached preview for `id` to cfg::PREVIEW_DIR. Any
// pre-existing thumb for the id is removed first, and a failed write leaves
// nothing behind — so "a thumb exists for id N" implies it came from the
// CURRENT photo N, which is what keeps a reissued id from inheriting a stale
// picture.
bool persist(uint32_t id);

// CORE 0. Pin and return the cached preview for `id`, or an invalid Handle.
Handle acquire(uint32_t id);

// CORE 0. Tier 2: load the thumb for `id` from the card into a slot and pin it.
// Gated on the PHOTO still existing — a derived file must never outlive the
// photo it came from, so an orphan is reaped here and reported as a miss. The
// capture instant is recovered from the thumb's EXIF (absent -> takenAt 0).
Handle acquireFromStorage(uint32_t id);

void release(Handle& handle);

// CORE 0. True while Core 1 is mid-generate for exactly this id.
bool isGenerating(uint32_t id);

// CORE 0. Bounded, watchdog-fed poll until `id` is no longer generating.
// Returns true if a preview for `id` exists when the wait ends.
bool waitFor(uint32_t id, uint32_t timeoutMs);

// Drop every cached preview. Called when the id space may have been reissued
// (photoStore::reconcileWithStorage) or the card may have changed underneath us
// (capture::resumeAfterMsc). `reason` is a short label for the log line.
void clearAll(const char* reason);

// Drop every preview whose photo id is strictly below `before` — cache slots
// AND the thumbs on the card.
//
// The counterpart to `photoStore::removeBelow`, and it must be called with the
// same bound. A thumb outliving its photo is not merely stale: it occupies the
// card that releasing the photo was meant to free, so skipping this turns a
// release into a partial one that looks complete.
//
// Touches the card; call from loop() only.
void evictBelow(uint32_t before);

// Test helper: release every buffer and reset the statics.
void resetForTest();

}  // namespace previewStore

#endif  // PREVIEW_STORE_H
