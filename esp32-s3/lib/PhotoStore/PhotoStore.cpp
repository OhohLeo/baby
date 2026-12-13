#include "PhotoStore.h"

#include <Preferences.h>
#include <SD_MMC.h>

#include <array>
#include <cctype>
#include <cstring>

#include "ClockCodec.h"
#include "Config.h"
#include "DeepSleep.h"
#include "Logger.h"
#include "Storage.h"

namespace photoStore {
namespace {

static uint32_t s_nextId = 0;
static bool s_loaded = false;
static bool s_reconciled = false;

}  // namespace

bool idFromEntryName(const char* name, uint32_t& outId) {
    // SD_MMC may return a full path or a basename depending on board.
    const char* base = strrchr(name, '/');
    base = (base != nullptr) ? (base + 1) : name;
    constexpr size_t kNameLen = 6 + 6 + 4;  // photo_ + digits + .jpg
    if (strlen(base) != kNameLen || strncmp(base, "photo_", 6) != 0 ||
        strcmp(base + 12, ".jpg") != 0) {
        return false;
    }
    char digits[7] = {};
    memcpy(digits, base + 6, 6);
    return parseId(digits, outId);
}

namespace {

void ensureLoaded() {
    if (s_loaded) {
        return;
    }
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_PHOTO_NAMESPACE, true)) {
        s_nextId = 0;
        s_loaded = true;
        return;
    }
    s_nextId = prefs.getUInt(cfg::NVS_PHOTO_NEXT_ID_KEY, 0);
    prefs.end();
    s_loaded = true;
}

bool persistNextId(uint32_t nextId) {
    Preferences prefs;
    if (!prefs.begin(cfg::NVS_PHOTO_NAMESPACE, false)) {
        LOG_ERROR(TAG_CAM, "Failed to open photo NVS namespace for write");
        return false;
    }
    const bool ok = prefs.putUInt(cfg::NVS_PHOTO_NEXT_ID_KEY, nextId) > 0;
    prefs.end();
    if (!ok) {
        LOG_ERROR(TAG_CAM, "Failed to persist photo next_id=%u", static_cast<unsigned int>(nextId));
    }
    return ok;
}

}  // namespace

bool parseId(const char* raw, uint32_t& outId) {
    if (raw == nullptr || raw[0] == '\0') {
        return false;
    }

    size_t len = 0;
    while (raw[len] != '\0') {
        if (!isdigit(static_cast<unsigned char>(raw[len]))) {
            return false;
        }
        ++len;
        if (len > cfg::PHOTO_ID_MAX_DIGITS) {
            return false;
        }
    }

    uint32_t value = 0;
    for (size_t i = 0; i < len; ++i) {
        value = (value * 10u) + static_cast<uint32_t>(raw[i] - '0');
    }
    outId = value;
    return true;
}

bool reserveId(uint32_t& outId) {
    ensureLoaded();
    if (s_nextId > cfg::PHOTO_ID_MAX) {
        LOG_ERROR(TAG_CAM, "Photo id ceiling reached (%u) — capture refused",
                  static_cast<unsigned int>(cfg::PHOTO_ID_MAX));
        return false;
    }
    outId = s_nextId;
    return true;
}

bool commitId(uint32_t id) {
    ensureLoaded();
    const uint32_t next = id + 1u;
    if (!persistNextId(next)) {
        return false;
    }
    s_nextId = next;
    return true;
}

bool reconcileWithStorage() {
    // The latch is set ONLY on the success path below. Setting it up-front
    // burned the single reconcile attempt on any transient failure — an SD
    // hiccup, or a /photos directory that does not exist yet (it is created
    // lazily on first write). After that the early-out above returns true
    // without ever advancing s_nextId, so the caller re-reserves the same
    // colliding id, fails, and every subsequent capture repeats it: PHOTO_FAILED
    // forever on a healthy card until reboot.
    if (s_reconciled) {
        return true;
    }
    ensureLoaded();

    // Directory scan touches SD_MMC — hold the cross-core SD lock so a Core-0
    // HTTP/logger access cannot interleave (recursive: capture path may
    // already hold it).
    storage::SdLock sdGuard;
    if (!sdGuard.held()) {
        LOG_WARNING(TAG_CAM, "Photo reconcile: SD bus busy");
        return false;
    }
    File dir = SD_MMC.open(cfg::PHOTO_DIR);
    if (!dir || !dir.isDirectory()) {
        LOG_WARNING(TAG_CAM, "Photo reconcile: cannot open %s", cfg::PHOTO_DIR);
        return false;
    }

    uint32_t maxStem = 0;
    bool found = false;
    while (true) {
        File entry = dir.openNextFile();
        if (!entry) {
            break;
        }
        uint32_t stem = 0;
        if (idFromEntryName(entry.name(), stem) && (!found || stem > maxStem)) {
            maxStem = stem;
            found = true;
        }
        entry.close();
    }
    dir.close();

    const uint32_t next = found ? (maxStem + 1u) : 0u;
    if (next > s_nextId) {
        if (!persistNextId(next)) {
            return false;
        }
        s_nextId = next;
        LOG_WARNING(TAG_CAM, "Photo reconcile: next_id advanced to %u",
                    static_cast<unsigned int>(s_nextId));
    }
    // Scan completed and the counter is consistent with the card — only now is
    // there nothing left for a second reconcile to discover.
    //
    // CALLER OBLIGATION: reissuing the id space invalidates any cached preview
    // keyed by id. The single caller (src/CaptureService.cpp) calls
    // previewStore::clearAll("reconcile") right after this; a new caller must
    // do the same. Not done here so the id counter stays free of preview
    // concerns.
    s_reconciled = true;
    return true;
}

uint32_t latestId() {
    ensureLoaded();
    return (s_nextId > 0) ? (s_nextId - 1u) : 0u;
}

bool entersPage(const uint32_t* ids, size_t count, size_t max, uint32_t id) {
    if (max == 0) {
        return false;
    }
    return count < max || id > ids[max - 1];
}

void insertNewest(uint32_t* ids, uint32_t* sizes, uint32_t* takenAt, size_t& count, size_t max,
                  uint32_t id, uint32_t size, uint32_t entryTakenAt) {
    // Insertion sort, descending, dropping the smallest once full. The caller
    // wants the NEWEST `max`, and the directory hands entries back in no
    // defined order — sorting after the fact would need the whole set in RAM,
    // which is what the bound exists to avoid.
    size_t pos = count;
    while (pos > 0 && ids[pos - 1] < id) {
        if (pos < max) {
            ids[pos] = ids[pos - 1];
            sizes[pos] = sizes[pos - 1];
            if (takenAt != nullptr) {
                takenAt[pos] = takenAt[pos - 1];
            }
        }
        --pos;
    }
    if (pos < max) {
        ids[pos] = id;
        sizes[pos] = size;
        if (takenAt != nullptr) {
            takenAt[pos] = entryTakenAt;
        }
        if (count < max) {
            ++count;
        }
    }
}

bool listIds(uint32_t after, uint32_t before, uint32_t* outIds, uint32_t* outSizes,
             uint32_t* outTakenAt, size_t max, size_t& outCount) {
    outCount = 0;
    if (outIds == nullptr || outSizes == nullptr || max == 0) {
        return true;
    }
    if (storage::isSuspended() || !storage::ensureMounted()) {
        return false;
    }

    storage::SdLock sdGuard;
    if (!sdGuard.held()) {
        LOG_WARNING(TAG_CAM, "Photo list: SD bus busy");
        return false;
    }
    File dir = SD_MMC.open(cfg::PHOTO_DIR);
    if (!dir || !dir.isDirectory()) {
        // No directory yet means no photos, which is an answer rather than a
        // fault: the card is fine and the caller's list is legitimately empty.
        return true;
    }

    // .bss, not stack: one sector's worth, used only here, on loopTask, under
    // the SD lock — so a single static buffer cannot be raced.
    static uint8_t s_head[cfg::EXIF_SCAN_BYTES];

    while (true) {
        File entry = dir.openNextFile();
        if (!entry) {
            break;
        }
        uint32_t id = 0;
        // The bounds are applied HERE, inside the walk, so the `max` newest
        // entries are chosen from what the client asked for rather than from
        // the whole card and then discarded — see the header.
        if (idFromEntryName(entry.name(), id) && (after == 0 || id > after) &&
            (before == 0 || id < before) && entersPage(outIds, outCount, max, id)) {
            const uint32_t size = static_cast<uint32_t>(entry.size());
            uint32_t takenAt = 0;
            if (outTakenAt != nullptr) {
                // One read on the handle the walk already opened: no extra
                // FAT lookup, and only for entries that make the page.
                const int n = entry.read(s_head, sizeof(s_head));
                if (n <= 0 ||
                    !clockCodec::findExifTakenAt(s_head, static_cast<size_t>(n), takenAt)) {
                    takenAt = 0;
                }
            }
            insertNewest(outIds, outSizes, outTakenAt, outCount, max, id, size, takenAt);
        }
        entry.close();
    }
    dir.close();
    return true;
}

bool removeBelow(uint32_t before, uint32_t& outDeleted, uint64_t& outFreed) {
    outDeleted = 0;
    outFreed = 0;
    if (before == 0) {
        // Nothing is below zero. Answering success rather than rejecting means
        // a caller with nothing to release needs no special case.
        return true;
    }
    if (storage::isSuspended() || !storage::ensureMounted()) {
        return false;
    }

    storage::SdLock sdGuard;
    if (!sdGuard.held()) {
        LOG_WARNING(TAG_CAM, "Photo release: SD bus busy");
        return false;
    }
    File dir = SD_MMC.open(cfg::PHOTO_DIR);
    if (!dir || !dir.isDirectory()) {
        return true;
    }

    // Collect first, delete after. Removing entries while walking the same
    // directory handle is undefined on FAT, and a half-walked release would be
    // silently partial — the caller would believe the space came back.
    std::array<uint32_t, cfg::PHOTO_RELEASE_BATCH_MAX> doomed{};
    std::array<uint32_t, cfg::PHOTO_RELEASE_BATCH_MAX> sizes{};
    size_t count = 0;
    while (count < doomed.size()) {
        File entry = dir.openNextFile();
        if (!entry) {
            break;
        }
        uint32_t id = 0;
        if (idFromEntryName(entry.name(), id) && id < before) {
            doomed[count] = id;
            sizes[count] = static_cast<uint32_t>(entry.size());
            ++count;
        }
        entry.close();
    }
    dir.close();

    std::array<char, cfg::FILENAME_BUF_SIZE> path{};
    for (size_t i = 0; i < count; ++i) {
        deepsleep::generateFilename(path.data(), path.size(), static_cast<int32_t>(doomed[i]));
        if (SD_MMC.remove(path.data())) {
            ++outDeleted;
            outFreed += sizes[i];
        } else {
            // Already gone is the expected case on a retry, and is success for
            // the caller's purpose. A genuine failure is logged and skipped
            // rather than aborting the batch: one stuck file must not hold the
            // whole card hostage.
            LOG_WARNING(TAG_CAM, "Photo release: %s not removed", path.data());
        }
    }
    if (outDeleted > 0) {
        LOG_INFO(TAG_CAM, "Released %u photos below %u (%u bytes)",
                 static_cast<unsigned int>(outDeleted), static_cast<unsigned int>(before),
                 static_cast<unsigned int>(outFreed));
    }
    return true;
}

void resetForTest() {
    s_nextId = 0;
    s_loaded = false;
    s_reconciled = false;
}

}  // namespace photoStore
