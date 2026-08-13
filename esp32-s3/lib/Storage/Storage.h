#ifndef STORAGE_H
#define STORAGE_H

#include <cstddef>
#include <cstdint>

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

// Tear the VFS mount down (SD_MMC.end()) and clear the mount latch. Needed
// before another owner drives the card at the raw-sector level — SD_MMC.end()
// runs esp_vfs_fat_sdmmc_unmount() and deinits the SDMMC host, so the slot is
// free for a fresh sdmmc_host_init() by that owner.
bool unmount();

// Suspend gate: while suspended, ensureMounted()/saveFile()/ensureDir() fail
// fast instead of touching (or re-mounting) the card.
//
// This is what makes USB MSC safe. `ensureMounted()` is called lazily from the
// capture path and from GET /photos, so without this latch a stray HTTP request
// would re-mount the FAT VFS while USB owns the raw sectors — the VFS caches FAT
// and directory sectors, and two writers on one card corrupts the filesystem.
// Exclusion here is by ownership, not by the mutex: the MSC callbacks run on the
// TinyUSB task and cannot hold a lock taken on Core 0.
void setSuspended(bool suspended);
bool isSuspended();

// Cross-core SD_MMC lock. Capture (Core 1), HTTP handlers, and logger flush
// (Core 0) must not touch the card concurrently — SD_MMC is not thread-safe.
// Call initSdLock() once from setup() (single-threaded stage) before any
// other task can contend; lazy creation from two cores would race.
//
// `lockSd()` is BOUNDED (cfg::SD_LOCK_TIMEOUT_MS) and returns false if the
// lock could not be taken in that window — an unbounded take turns one wedged
// SD op into a permanent cross-core deadlock. `unlockSd()` must be called ONLY
// when `lockSd()` returned true; prefer the SdLock guard, which pairs them.
void initSdLock();
bool lockSd();
void unlockSd();

// RAII guard for lockSd()/unlockSd(). Callers that can fail gracefully MUST
// check `held()` — on a false result the card is being used by another task
// and touching SD_MMC anyway would race it.
class SdLock {
   public:
    SdLock() : held_(lockSd()) {}
    ~SdLock() {
        if (held_) {
            unlockSd();
        }
    }
    bool held() const { return held_; }
    SdLock(const SdLock&) = delete;
    SdLock& operator=(const SdLock&) = delete;

   private:
    bool held_;
};

}  // namespace storage

#endif
