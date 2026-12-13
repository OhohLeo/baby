#ifndef PHOTO_STORE_H
#define PHOTO_STORE_H

#include <cstddef>
#include <cstdint>

namespace photoStore {

// Reserve the next free identifier. False when the counter has saturated at
// cfg::PHOTO_ID_MAX (feature.md §2 Ceiling) — caller emits PHOTO_FAILED.
bool reserveId(uint32_t& outId);

// Persist `id + 1` as the next free identifier. Called ONLY after the JPEG is
// durably written, so a failed capture never burns an id.
bool commitId(uint32_t id);

// Highest identifier ever issued, or 0 when none has been. Read from the
// durable counter, NEVER from the files on the card — releasing photos empties
// the card without rewinding the counter, and reporting a listing-derived
// figure would make a release indistinguishable from a counter restart. They
// mean opposite things.
uint32_t latestId();

// Pure: `photo_<6 digits>.jpg` (with or without a directory prefix) -> the id.
// False for anything else.
//
// Exported so the preview store can read the SAME grammar rather than keeping
// its own copy: thumbs are named after the photo they derive from, and two
// parsers for one filename shape can drift — at which point a thumb outlives
// its photo silently.
bool idFromEntryName(const char* name, uint32_t& outId);

// Pure: validate an HTTP path argument against `^[0-9]{1,6}$` and convert.
// Accepts zero padding ("000042" -> 42); rejects empty, non-digit, >6 digits.
bool parseId(const char* raw, uint32_t& outId);

// One-shot resync against the card when a reserved id collides with an
// existing file (NVS erased, or a card carrying photos moved between devices).
bool reconcileWithStorage();

// Identifiers currently on the card, DESCENDING, at most `max` of them, with
// each one's size beside it. `outCount` reports how many were written.
//
// `after` and `before` are exclusive bounds applied DURING the walk, not after
// it: filtering afterwards would gather the newest `max` ids and then discard
// them all, so a client paging backwards would get an empty page and could
// never see past the newest `max` photos. 0 means unbounded on that side.
//
// Sizes come from the same walk rather than a second pass: the directory entry
// already carries them, and re-opening every file to ask again would be one
// card round trip per photo for something already in hand.
//
// Capture times come from the same walk too, when `outTakenAt` is non-null:
// for an entry that will enter the page, the first cfg::EXIF_SCAN_BYTES are
// read from the handle the walk already has open and the EXIF APP1 parsed
// (clockCodec::findExifTakenAt). 0 = undated (no stamp, a damaged one, or a
// photo from before the device could date photos). The file is the single
// source of truth, so the listing, X-Photo-Taken-At and the EXIF agree by
// construction.
//
// Bounded by the caller's buffers: a directory walk must not size an allocation
// from what the card happens to hold.
//
// Walks the directory, so it takes the SD lock — call from loop() only, never
// from an HTTP handler on the AsyncTCP task.
bool listIds(uint32_t after, uint32_t before, uint32_t* outIds, uint32_t* outSizes,
             uint32_t* outTakenAt, size_t max, size_t& outCount);

// PURE. Would `id` enter a page holding `count` ids (descending) of at most
// `max`? Lets the walk skip the EXIF read for an entry that would be dropped.
bool entersPage(const uint32_t* ids, size_t count, size_t max, uint32_t id);

// PURE. One step of listIds' bounded insertion sort: keep the `max` largest
// ids DESCENDING, dropping the smallest once full, with each id's size and
// capture time moving alongside it. `takenAt` may be null.
void insertNewest(uint32_t* ids, uint32_t* sizes, uint32_t* takenAt, size_t& count, size_t max,
                  uint32_t id, uint32_t size, uint32_t entryTakenAt);

// Delete every stored photo whose id is strictly below `before`, reporting how
// many went and how many bytes came back.
//
// Idempotent: an id already gone counts as released, because the caller's
// intent — "these need not exist any more" — is satisfied either way. Returns
// false only when the card could not be reached at all.
//
// DOES NOT touch previews. Deliberately, and for the same reason
// `reconcileWithStorage` does not: this module owns identifiers and photo
// files, not anything derived from them. CALLER OBLIGATION — a preview must
// never outlive its photo, so a caller that releases photos MUST call
// `previewStore::evictBelow` with the same bound.
//
// Takes the SD lock; call from loop() only.
bool removeBelow(uint32_t before, uint32_t& outDeleted, uint64_t& outFreed);

// Test helper: clear the lazy-load / reconcile statics so the next call
// re-reads NVS. Not used on the production path.
void resetForTest();

}  // namespace photoStore

#endif
