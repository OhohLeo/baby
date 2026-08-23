#include "PhotoStore.h"

#include <Preferences.h>
#include <SD_MMC.h>

#include <cctype>
#include <cstring>

#include "Config.h"
#include "Logger.h"
#include "Storage.h"

namespace photoStore {
namespace {

static uint32_t s_nextId = 0;
static bool s_loaded = false;
static bool s_reconciled = false;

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
    // photo_<6 digits>.jpg → stem length 6, prefix "photo_", suffix ".jpg"
    constexpr size_t kNameLen = 6 + 6 + 4;  // photo_ + digits + .jpg
    while (true) {
        File entry = dir.openNextFile();
        if (!entry) {
            break;
        }
        const char* name = entry.name();
        // SD_MMC may return a full path or a basename depending on board.
        const char* base = strrchr(name, '/');
        base = (base != nullptr) ? (base + 1) : name;

        if (strlen(base) == kNameLen && strncmp(base, "photo_", 6) == 0 &&
            strcmp(base + 12, ".jpg") == 0) {
            char digits[7] = {};
            memcpy(digits, base + 6, 6);
            uint32_t stem = 0;
            if (parseId(digits, stem)) {
                if (!found || stem > maxStem) {
                    maxStem = stem;
                    found = true;
                }
            }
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

void resetForTest() {
    s_nextId = 0;
    s_loaded = false;
    s_reconciled = false;
}

}  // namespace photoStore
