#ifndef STORAGE_H
#define STORAGE_H

#include <cstdint>
#include <cstddef>

namespace storage {

bool initStorage();
bool saveFile(const char* path, const uint8_t* buf, size_t len);

// Ensure a single-level directory exists (creates it if missing). Returns true
// if the directory exists or was created.
bool ensureDir(const char* dir);

// Idempotent mount: returns true immediately when already mounted, otherwise
// calls initStorage() and records the result. Used by capture and GET /photos.
bool ensureMounted();

// True when the SD card is currently considered mounted (no side effect).
bool isMounted();

// Cross-core SD_MMC lock. Capture (Core 1), HTTP handlers, and logger flush
// (Core 0) must not touch the card concurrently — SD_MMC is not thread-safe.
// Call initSdLock() once from setup() (single-threaded stage) before any
// other task can contend; lazy creation from two cores would race.
void initSdLock();
void lockSd();
void unlockSd();

// RAII guard for lockSd()/unlockSd().
class SdLock {
public:
    SdLock() { lockSd(); }
    ~SdLock() { unlockSd(); }
    SdLock(const SdLock&) = delete;
    SdLock& operator=(const SdLock&) = delete;
};

}

#endif
