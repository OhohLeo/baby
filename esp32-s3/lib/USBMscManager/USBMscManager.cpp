#include "USBMscManager.h"

#include "Config.h"
#include "CooperativeWait.h"
#include "Logger.h"

// ---------------------------------------------------------------------------
// Shared state + pure policy. Compiled unconditionally so the wokwi env — which
// never builds the USB hardware path — can still link and unit-test this.
// ---------------------------------------------------------------------------

namespace {
bool s_mscAllowed = true;
usbMsc::CameraGateFn s_pauseCameraFn = nullptr;
usbMsc::CameraGateFn s_resumeCameraFn = nullptr;
}  // namespace

// cppcheck-suppress unusedFunction
void usbMsc::setMscAllowed(bool allowed) {
    if (s_mscAllowed == allowed) {
        return;
    }
    s_mscAllowed = allowed;
    // The transition itself is deferred to update() on loopTask: this is
    // reachable from a serial/BLE callback, and unmounting the card from a
    // foreign task is exactly the cross-core race SdLock exists to prevent.
    LOG_INFO(TAG_USB, "MSC sharing %s", allowed ? "enabled" : "disabled");
}

// cppcheck-suppress unusedFunction
void usbMsc::enable() { setMscAllowed(true); }

// cppcheck-suppress unusedFunction
void usbMsc::disable() { setMscAllowed(false); }

// cppcheck-suppress unusedFunction
auto usbMsc::isMscAllowed() -> bool { return s_mscAllowed; }

// cppcheck-suppress unusedFunction
void usbMsc::setCameraGateCallbacks(CameraGateFn pause, CameraGateFn resume) {
    s_pauseCameraFn = pause;
    s_resumeCameraFn = resume;
}

// The entire ownership decision. Total function of its inputs, no state read:
// every "should USB have the card right now?" question in this module routes
// through here so the policy is testable without a USB host or an SD card.
auto usbMsc::decideOwner(bool hostPresent, bool allowed, bool sleepPending) -> Owner {
    if (!hostPresent || !allowed || sleepPending) {
        return Owner::Sd;
    }
    return Owner::Msc;
}

// Map one MSC callback onto whole-sector transfers through the bounce buffer.
//
// TinyUSB addresses the medium as (lba, byte offset within that sector), and
// bufsize is not guaranteed to be a sector multiple — but sdmmc_read_sectors /
// sdmmc_write_sectors only speak whole sectors. So: fold offset into an absolute
// byte address, round out to the enclosing sector span, and hand the caller back
// the slice of the bounce buffer its payload actually occupies.
auto usbMsc::planTransfer(uint32_t lba, uint32_t offset, uint32_t bufsize, uint32_t sectorSize,
                          uint32_t bufCapacity, uint32_t cardSectors) -> TransferPlan {
    TransferPlan plan{0, 0, 0, 0, false};
    if (sectorSize == 0 || bufsize == 0 || cardSectors == 0 || bufCapacity < sectorSize) {
        return plan;
    }

    // 64-bit: a 32 GB card is 62.5 M sectors, so lba * sectorSize overflows a
    // uint32_t well inside the range of cards this slot accepts.
    const uint64_t absolute =
        (static_cast<uint64_t>(lba) * static_cast<uint64_t>(sectorSize)) + offset;
    const uint64_t startSector = absolute / sectorSize;
    if (startSector >= cardSectors) {
        return plan;
    }

    plan.startSector = static_cast<uint32_t>(startSector);
    plan.byteOffset = static_cast<uint32_t>(absolute % sectorSize);
    // Clamp before the sector arithmetic below, so byteOffset + byteCount +
    // sectorSize cannot overflow on a nonsense bufsize. In practice bufsize
    // never exceeds CONFIG_TINYUSB_MSC_BUFSIZE; a short return is legal anyway.
    plan.byteCount = (bufsize > bufCapacity) ? bufCapacity : bufsize;

    const uint32_t maxSectors = bufCapacity / sectorSize;
    uint32_t sectorCount = (plan.byteOffset + plan.byteCount + sectorSize - 1) / sectorSize;
    if (sectorCount > maxSectors) {
        sectorCount = maxSectors;
        plan.byteCount = (sectorCount * sectorSize) - plan.byteOffset;
    }

    // Never run off the end of the card: a host probing past the last sector
    // must get an error, not a wrapped read.
    if (plan.startSector + sectorCount > cardSectors) {
        return plan;
    }

    plan.sectorCount = sectorCount;
    plan.valid = true;
    return plan;
}

// ---------------------------------------------------------------------------
// Hardware path
// ---------------------------------------------------------------------------

#ifdef ENABLE_USB_MSC

#include <Arduino.h>
#include <USB.h>
#include <USBMSC.h>
#include <driver/sdmmc_host.h>
#include <esp_heap_caps.h>
#include <esp_task_wdt.h>
#include <sdmmc_cmd.h>

#include <cstring>

#include "Storage.h"

namespace {

// Constructed at static-init time, which is deliberate and load-bearing: the
// USBMSC constructor calls tinyusb_enable_interface(), and that hard-fails once
// TinyUSB is initialised. The MSC descriptor must therefore be registered before
// anything calls USB.begin().
USBMSC s_msc;

sdmmc_card_t s_card{};
uint8_t* s_ioBuf = nullptr;
uint32_t s_cardSectors = 0;
uint32_t s_sectorSize = cfg::USB_MSC_SECTOR_SIZE;

bool s_begun = false;
usbMsc::Owner s_owner = usbMsc::Owner::Sd;

// Set on the TinyUSB task, read on loopTask.
volatile bool s_hostPresent = false;
volatile bool s_hostEjected = false;
volatile bool s_mscIoEnabled = false;
// Only the TinyUSB task services MSC callbacks, and it does so one transfer at a
// time, so the non-atomic increment/decrement below cannot race itself. loopTask
// only ever reads it.
volatile uint32_t s_mscIoInFlight = 0;

// loopTask-only.
bool s_ejectHold = false;
bool s_sleepPending = false;

void usbEventCallback(void* /*arg*/, esp_event_base_t base, int32_t id, void* /*data*/) {
    if (base != ARDUINO_USB_EVENTS) {
        return;
    }
    // Flags only — this runs on the TinyUSB task, and unmounting the SD card
    // from here would race the Core-1 capture path.
    switch (id) {
        case ARDUINO_USB_STARTED_EVENT:
        case ARDUINO_USB_RESUME_EVENT:
            s_hostPresent = true;
            break;
        case ARDUINO_USB_STOPPED_EVENT:
        case ARDUINO_USB_SUSPEND_EVENT:
            s_hostPresent = false;
            break;
        default:
            break;
    }
}

int32_t onMscRead(uint32_t lba, uint32_t offset, void* buffer, uint32_t bufsize) {
    if (!s_mscIoEnabled || buffer == nullptr || s_ioBuf == nullptr) {
        return -1;
    }
    ++s_mscIoInFlight;
    int32_t result = -1;

    const usbMsc::TransferPlan plan = usbMsc::planTransfer(lba, offset, bufsize, s_sectorSize,
                                                           cfg::USB_MSC_IO_BUF_SIZE, s_cardSectors);
    if (!plan.valid) {
        LOG_WARNING(TAG_USB, "MSC read out of range (lba=%lu off=%lu len=%lu)",
                    static_cast<unsigned long>(lba), static_cast<unsigned long>(offset),
                    static_cast<unsigned long>(bufsize));
    } else if (sdmmc_read_sectors(&s_card, s_ioBuf, plan.startSector, plan.sectorCount) != ESP_OK) {
        LOG_ERROR(TAG_USB, "MSC read failed at sector %lu (+%lu)",
                  static_cast<unsigned long>(plan.startSector),
                  static_cast<unsigned long>(plan.sectorCount));
    } else {
        memcpy(buffer, s_ioBuf + plan.byteOffset, plan.byteCount);
        result = static_cast<int32_t>(plan.byteCount);
    }

    --s_mscIoInFlight;
    return result;
}

int32_t onMscWrite(uint32_t lba, uint32_t offset, uint8_t* buffer, uint32_t bufsize) {
    if (!s_mscIoEnabled || buffer == nullptr || s_ioBuf == nullptr) {
        return -1;
    }
    ++s_mscIoInFlight;
    int32_t result = -1;

    const usbMsc::TransferPlan plan = usbMsc::planTransfer(lba, offset, bufsize, s_sectorSize,
                                                           cfg::USB_MSC_IO_BUF_SIZE, s_cardSectors);
    if (!plan.valid) {
        LOG_WARNING(TAG_USB, "MSC write out of range (lba=%lu off=%lu len=%lu)",
                    static_cast<unsigned long>(lba), static_cast<unsigned long>(offset),
                    static_cast<unsigned long>(bufsize));
        --s_mscIoInFlight;
        return result;
    }

    // Read-modify-write whenever the payload does not cover the sector span
    // exactly, otherwise the bytes we are not replacing would be written back as
    // whatever the bounce buffer happened to hold — silent corruption of the
    // neighbouring half of a sector.
    bool ready = true;
    if (plan.byteOffset != 0 || plan.byteCount != (plan.sectorCount * s_sectorSize)) {
        ready = sdmmc_read_sectors(&s_card, s_ioBuf, plan.startSector, plan.sectorCount) == ESP_OK;
        if (!ready) {
            LOG_ERROR(TAG_USB, "MSC read-modify-write pre-read failed at sector %lu",
                      static_cast<unsigned long>(plan.startSector));
        }
    }
    if (ready) {
        memcpy(s_ioBuf + plan.byteOffset, buffer, plan.byteCount);
        if (sdmmc_write_sectors(&s_card, s_ioBuf, plan.startSector, plan.sectorCount) == ESP_OK) {
            result = static_cast<int32_t>(plan.byteCount);
        } else {
            LOG_ERROR(TAG_USB, "MSC write failed at sector %lu (+%lu)",
                      static_cast<unsigned long>(plan.startSector),
                      static_cast<unsigned long>(plan.sectorCount));
        }
    }

    --s_mscIoInFlight;
    return result;
}

bool onMscStartStop(uint8_t /*power_condition*/, bool start, bool load_eject) {
    // A host-side "Safely remove" lands here. Latch it and let update() do the
    // actual handover on loopTask.
    if (load_eject && !start) {
        s_hostEjected = true;
    }
    return true;
}

// Bring the card up for raw sector access, after the VFS mount has been torn
// down. Deliberately NOT reusing Arduino's SD_MMC: SDMMCFS keeps its
// sdmmc_card_t private, and only one owner may initialise the host at a time.
bool mountCardRaw() {
    sdmmc_host_t host = SDMMC_HOST_DEFAULT();
    host.slot = SDMMC_HOST_SLOT_1;
    // 1-bit, matching how Storage mounts it — the board wires only D0.
    host.flags = SDMMC_HOST_FLAG_1BIT;
    // 20 MHz rather than the 40 MHz Storage uses. Host bulk transfers on a
    // 1-bit bus are latency-bound, not clock-bound, so the conservative clock
    // costs nothing measurable and buys margin on marginal cards.
    host.max_freq_khz = SDMMC_FREQ_DEFAULT;

    sdmmc_slot_config_t slot = SDMMC_SLOT_CONFIG_DEFAULT();
    slot.clk = static_cast<gpio_num_t>(cfg::SdMmcPins::SD_MMC_CLK);
    slot.cmd = static_cast<gpio_num_t>(cfg::SdMmcPins::SD_MMC_CMD);
    slot.d0 = static_cast<gpio_num_t>(cfg::SdMmcPins::SD_MMC_D0);
    slot.d1 = GPIO_NUM_NC;
    slot.d2 = GPIO_NUM_NC;
    slot.d3 = GPIO_NUM_NC;
    slot.gpio_cd = SDMMC_SLOT_NO_CD;
    slot.gpio_wp = SDMMC_SLOT_NO_WP;
    slot.width = 1;

    esp_err_t err = sdmmc_host_init();
    if (err != ESP_OK) {
        LOG_ERROR(TAG_USB, "sdmmc_host_init failed (0x%x)", static_cast<int>(err));
        return false;
    }
    err = sdmmc_host_init_slot(SDMMC_HOST_SLOT_1, &slot);
    if (err != ESP_OK) {
        LOG_ERROR(TAG_USB, "sdmmc_host_init_slot failed (0x%x)", static_cast<int>(err));
        (void)sdmmc_host_deinit();
        return false;
    }
    err = sdmmc_card_init(&host, &s_card);
    if (err != ESP_OK) {
        LOG_ERROR(TAG_USB, "sdmmc_card_init failed (0x%x)", static_cast<int>(err));
        (void)sdmmc_host_deinit();
        return false;
    }

    s_cardSectors = static_cast<uint32_t>(s_card.csd.capacity);
    s_sectorSize = static_cast<uint32_t>(s_card.csd.sector_size);
    // USBMSC::begin takes the block size as a uint16_t, and every SDHC/SDXC card
    // reports 512. Anything else means we misread the CSD — refuse rather than
    // present the host a geometry that does not match the medium.
    if (s_sectorSize != cfg::USB_MSC_SECTOR_SIZE || s_cardSectors == 0) {
        LOG_ERROR(TAG_USB, "Unexpected card geometry (%lu sectors of %lu B)",
                  static_cast<unsigned long>(s_cardSectors),
                  static_cast<unsigned long>(s_sectorSize));
        (void)sdmmc_host_deinit();
        return false;
    }
    return true;
}

// Give the card back to the camera side. Split out so both the failure rollback
// in acquireForHost() and the normal release path share it.
void restoreSdOwnership() {
    storage::setSuspended(false);
    if (!storage::ensureMounted()) {
        LOG_ERROR(TAG_USB, "SD remount failed after MSC release");
    }
#if LOG_ENABLE_FILE
    logger::start();
#endif
    if (s_resumeCameraFn != nullptr) {
        s_resumeCameraFn();
    }
}

bool acquireForHost() {
    LOG_INFO(TAG_USB, "MSC acquire: handing SD card to host");

    // 1. Drain the camera first. An in-flight capture must finish its write —
    //    interrupting it is the torn-photo case feature.md §2 forbids.
    if (s_pauseCameraFn != nullptr) {
        s_pauseCameraFn();
    }
    // 2. Flush buffered log lines to the card while we still own the VFS, and
    //    stop the flush task so it cannot wake up mid-handover.
#if LOG_ENABLE_FILE
    logger::shutdown();
#endif
    // 3. Drain any remaining HTTP-side SD op, then latch the card closed. From
    //    here on ensureMounted()/saveFile()/ensureDir() fail fast instead of
    //    re-mounting the VFS behind USB's back.
    {
        storage::SdLock guard;
        if (!guard.held()) {
            LOG_ERROR(TAG_USB, "MSC acquire aborted — SD bus busy");
            restoreSdOwnership();
            return false;
        }
        storage::setSuspended(true);
    }
    // 4. Drop the VFS mount (this also deinits the SDMMC host).
    if (!storage::unmount()) {
        LOG_ERROR(TAG_USB, "MSC acquire aborted — unmount failed");
        restoreSdOwnership();
        return false;
    }
    // 5. Re-open the card for raw sector access.
    if (!mountCardRaw()) {
        LOG_ERROR(TAG_USB, "MSC acquire aborted — raw card init failed");
        restoreSdOwnership();
        return false;
    }
    // 6. Present the medium.
    if (!s_msc.begin(s_cardSectors, static_cast<uint16_t>(s_sectorSize))) {
        LOG_ERROR(TAG_USB, "USBMSC begin failed");
        (void)sdmmc_host_deinit();
        restoreSdOwnership();
        return false;
    }
    s_mscIoEnabled = true;
    s_msc.mediaPresent(true);

    LOG_INFO(TAG_USB, "MSC active — %lu sectors of %lu B shared with host",
             static_cast<unsigned long>(s_cardSectors), static_cast<unsigned long>(s_sectorSize));
    return true;
}

void releaseToCamera() {
    LOG_INFO(TAG_USB, "MSC release: returning SD card to camera");

    // Close the door before tearing anything down, so a callback that arrives
    // mid-teardown returns -1 rather than touching a de-initialised host.
    s_mscIoEnabled = false;

    const uint32_t start = millis();
    while (s_mscIoInFlight != 0 && (millis() - start) < cfg::USB_MSC_IO_DRAIN_TIMEOUT_MS) {
        (void)esp_task_wdt_reset();  // legitimate long block; keep loopTask alive
        cooperativeWait::wait(1, millis, delay);
    }
    if (s_mscIoInFlight != 0) {
        LOG_WARNING(TAG_USB, "MSC I/O still in flight after %lu ms — proceeding",
                    static_cast<unsigned long>(cfg::USB_MSC_IO_DRAIN_TIMEOUT_MS));
    }

    s_msc.mediaPresent(false);
    s_msc.end();
    (void)sdmmc_host_deinit();
    s_cardSectors = 0;

    restoreSdOwnership();
    LOG_INFO(TAG_USB, "SD card returned to camera");
}

}  // namespace

// cppcheck-suppress unusedFunction
auto usbMsc::begin() -> bool {
    if (s_begun) {
        return true;
    }
    // Internal DMA-capable RAM: PSRAM cannot back SDMMC DMA descriptors.
    s_ioBuf = static_cast<uint8_t*>(
        heap_caps_malloc(cfg::USB_MSC_IO_BUF_SIZE, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
    if (s_ioBuf == nullptr) {
        LOG_ERROR(TAG_USB, "MSC I/O buffer alloc failed (%lu B DMA)",
                  static_cast<unsigned long>(cfg::USB_MSC_IO_BUF_SIZE));
        return false;
    }

    s_msc.vendorID(cfg::USB_MSC_VENDOR_ID);
    s_msc.productID(cfg::USB_MSC_PRODUCT_ID);
    s_msc.productRevision(cfg::USB_MSC_PRODUCT_REV);
    s_msc.onRead(onMscRead);
    s_msc.onWrite(onMscWrite);
    s_msc.onStartStop(onMscStartStop);
    s_msc.mediaPresent(false);  // no medium until update() hands the card over

    USB.onEvent(usbEventCallback);
    USB.begin();

    s_begun = true;
    LOG_INFO(TAG_USB, "USB MSC initialised (sharing %s)", s_mscAllowed ? "allowed" : "disabled");
    return true;
}

// cppcheck-suppress unusedFunction
void usbMsc::update() {
    if (!s_begun) {
        return;
    }

    if (s_hostEjected) {
        s_hostEjected = false;
        s_ejectHold = true;
        LOG_INFO(TAG_USB, "Host ejected the drive");
    }

    const bool hostPresent = s_hostPresent;
    // A host that has gone away clears the hold, so re-plugging shares the card
    // again without needing an explicit re-enable.
    if (!hostPresent) {
        s_ejectHold = false;
    }

    const Owner desired = decideOwner(hostPresent, s_mscAllowed && !s_ejectHold, s_sleepPending);
    if (desired == s_owner) {
        return;
    }

    if (desired == Owner::Msc) {
        if (acquireForHost()) {
            s_owner = Owner::Msc;
        } else {
            // Hold off until the host cycles, rather than retrying the whole
            // unmount dance on every loop() tick.
            s_ejectHold = true;
        }
    } else {
        releaseToCamera();
        s_owner = Owner::Sd;
    }
}

// cppcheck-suppress unusedFunction
auto usbMsc::isHostConnected() -> bool { return s_hostPresent; }

// cppcheck-suppress unusedFunction
auto usbMsc::isMscActive() -> bool { return s_owner == Owner::Msc; }

// cppcheck-suppress unusedFunction
auto usbMsc::currentOwner() -> usbMsc::Owner { return s_owner; }

// cppcheck-suppress unusedFunction
void usbMsc::prepareForSleep() {
    if (!s_begun) {
        return;
    }
    s_sleepPending = true;
    update();  // synchronous: the card must be back with us before power drops
}

#else  // !ENABLE_USB_MSC

// Feature compiled out. Every hardware entry point is an inert no-op so src/
// can call into this module without an #ifdef of its own.

// cppcheck-suppress unusedFunction
auto usbMsc::begin() -> bool { return false; }

// cppcheck-suppress unusedFunction
void usbMsc::update() {}

// cppcheck-suppress unusedFunction
auto usbMsc::isHostConnected() -> bool { return false; }

// cppcheck-suppress unusedFunction
auto usbMsc::isMscActive() -> bool { return false; }

// cppcheck-suppress unusedFunction
auto usbMsc::currentOwner() -> usbMsc::Owner { return Owner::Sd; }

// cppcheck-suppress unusedFunction
void usbMsc::prepareForSleep() {}

#endif  // ENABLE_USB_MSC
