#ifndef PHOTO_STORE_H
#define PHOTO_STORE_H

#include <cstdint>

namespace photoStore {

// Reserve the next free identifier. False when the counter has saturated at
// cfg::PHOTO_ID_MAX (feature.md §2 Ceiling) — caller emits PHOTO_FAILED.
bool reserveId(uint32_t& outId);

// Persist `id + 1` as the next free identifier. Called ONLY after the JPEG is
// durably written, so a failed capture never burns an id.
bool commitId(uint32_t id);

// Pure: validate an HTTP path argument against `^[0-9]{1,6}$` and convert.
// Accepts zero padding ("000042" -> 42); rejects empty, non-digit, >6 digits.
bool parseId(const char* raw, uint32_t& outId);

// One-shot resync against the card when a reserved id collides with an
// existing file (NVS erased, or a card carrying photos moved between devices).
bool reconcileWithStorage();

// Test helper: clear the lazy-load / reconcile statics so the next call
// re-reads NVS. Not used on the production path.
void resetForTest();

}  // namespace photoStore

#endif
