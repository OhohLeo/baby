#include "CaptureService.h"

#include <Arduino.h>
#include <SD_MMC.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

#include <array>
#include <atomic>

#include "BatteryMonitor.h"
#include "BleConnectivity.h"
#include "CameraHandler.h"
#include "ClockCodec.h"
#include "CaptureGate.h"
#include "CooperativeWait.h"
#include "DeepSleep.h"
#include "EventBus.h"
#include "Logger.h"
#include "PhotoStore.h"
#include "PreviewStore.h"
#include "Storage.h"
#include "WallClock.h"
#include "esp_task_wdt.h"

namespace capture {
namespace {

// Set from the NimBLE host task (GATT write callback), consumed on loop()
// which posts to the Core-1 photo_capture task. Camera + SD work must NOT run
// on the host task — its stack is 8 KB (CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE)
// and already carries ~1 KB of logger frames. Funneling every capture through
// the dedicated task also makes "capture attempts are serialised" structural.
// std::atomic, not volatile: POST /capture now runs on the AsyncTCP task on
// Core 1 while loop() consumes these on Core 0, so both are written from two
// cores. volatile forbids the compiler caching them; it does not order them.
std::atomic<bool> s_captureRequested{false};
captureGate::Gate s_captureGate;
// Latched by usbMsc's camera gate while a USB host owns the SD card. Written on
// loopTask, read on both cores, so it must not be cached in a register.
std::atomic<bool> s_captureBlocked{false};
// Result of the most recent Core-1 attempt, published by runCaptureAttempt()
// before the done semaphore is given. Read on Core 0 by the `POST /capture`
// handler, which is the only consumer (BLE learns the outcome via
// notifyPhotoResult instead).
std::atomic<bool> s_lastCaptureOk{false};
std::atomic<uint32_t> s_lastCaptureId{0};
// The same attempt's capture instant (0 = undated). Published with the id.
std::atomic<uint32_t> s_lastCaptureTakenAt{0};
// Monotonic, incremented once per finished attempt — see completedAttempts().
std::atomic<uint32_t> s_completedAttempts{0};
TaskHandle_t s_captureTaskHandle = nullptr;
SemaphoreHandle_t s_captureDoneSem = nullptr;
#if LOG_ENABLE_FILE
bool s_loggerFileStarted = false;
#endif

// The frame a successful capture left HELD for preview generation. Only ever
// touched on the Core-1 task, between capturePhotoToStorage() returning true
// and producePendingPreview() releasing the camera.
struct PendingPreview {
    uint32_t id = 0;
    const uint8_t* data = nullptr;
    size_t len = 0;
    // The photo's stamp, carried so the preview's thumb gets byte-identical
    // EXIF fields (same instant, same offset) rather than re-reading the clock.
    uint32_t takenAt = 0;
    int16_t utcOffset = 0;
    bool valid = false;
};
PendingPreview s_pendingPreview;

// Reserve -> capture -> stamp -> store -> commit. Returns true and sets `outId`
// only when the JPEG is durably on the card; `outTakenAt` is its capture
// instant, or 0 when it went to the card undated. Runs on the Core-1
// photo_capture task.
// The SD mutex is taken only around actual SD_MMC work (each storage:: helper
// locks internally; the exists/reconcile block below locks here) — holding it
// across camera::capture() or the NVS commit would stall Core-0 HTTP/logger
// for the whole frame-grab duration for no reason.
bool capturePhotoToStorage(uint32_t& outId, uint32_t& outTakenAt) {
    // No RTC read here any more: the libc system time, seeded at boot from the
    // POC's PCF85063A and set by the app on every connection, is the only
    // clock read at runtime — so capture never touches the I2C bus it shares
    // with the camera's SCCB.
    if (!storage::ensureMounted()) {
        LOG_ERROR(TAG_STRG, "SD init failed");
        return false;
    }

#if LOG_ENABLE_FILE
    if (!s_loggerFileStarted) {
        logger::start();
        s_loggerFileStarted = true;
    }
#endif

    uint32_t id = 0;
    if (!photoStore::reserveId(id)) {
        return false;
    }

    std::array<char, cfg::FILENAME_BUF_SIZE> filename{};
    deepsleep::generateFilename(filename.data(), filename.size(), static_cast<int32_t>(id));

    {
        storage::SdLock sdGuard;
        if (!sdGuard.held()) {
            LOG_ERROR(TAG_CAM, "SD bus busy — capture refused");
            return false;
        }
        if (SD_MMC.exists(filename.data())) {
            LOG_WARNING(TAG_CAM, "Photo id %u collides with an existing file — reconciling",
                        static_cast<unsigned int>(id));
            (void)photoStore::reconcileWithStorage();
            // The id space has just been reissued (NVS erased, or a card
            // carrying photos moved between devices) — this is the ONLY event
            // that can make a cached preview point at the wrong photo, so it
            // is also the only place the cache must be dropped. Done at the
            // call site rather than inside PhotoStore to keep the id counter
            // free of preview concerns; see the note in PhotoStore.cpp.
            previewStore::clearAll("reconcile");
            if (!photoStore::reserveId(id)) {
                return false;
            }
            deepsleep::generateFilename(filename.data(), filename.size(), static_cast<int32_t>(id));
            if (SD_MMC.exists(filename.data())) {
                LOG_ERROR(TAG_CAM, "Photo id %u still collides after reconcile",
                          static_cast<unsigned int>(id));
                return false;
            }
        }
    }

    camera::CaptureResult result = camera::capture();
    if (!result.valid) {
        LOG_ERROR(TAG_CAM, "Capture failed");
        return false;
    }
    // Read the clock the moment the frame is in hand: this single value feeds
    // the EXIF, the POST /capture result and the preview, so all three agree.
    const wallClock::State clock = wallClock::now();

    // The APP1 goes between SOI (or the APP0/JFIF that follows it) and the rest
    // of the frame, by gather write: the frame buffer is neither modified nor
    // copied, so the preview below still decodes the exact bytes the sensor
    // produced. ~106 B of this task's 12 KB stack, 0 B PSRAM.
    std::array<uint8_t, cfg::EXIF_APP1_MAX> app1{};
    size_t app1Len = 0;
    const size_t insertAt =
        clock.known ? clockCodec::exifInsertOffset(result.data, result.length) : 0;
    if (insertAt != 0) {
        app1Len = clockCodec::buildExifApp1(clock.utc, clock.offset, app1.data(), app1.size());
    }
    // Dated ONLY if the stamp is actually in the file: taken_at, the header and
    // the EXIF must always agree (openapi PhotoIndexEntry.taken_at).
    const uint32_t takenAt = app1Len > 0 ? clock.utc : 0;

    bool success = false;
    if (app1Len > 0) {
        const storage::Part parts[] = {{result.data, insertAt},
                                       {app1.data(), app1Len},
                                       {result.data + insertAt, result.length - insertAt}};
        success = storage::saveFileParts(filename.data(), parts, sizeof(parts) / sizeof(parts[0]));
    } else {
        success = storage::saveFile(filename.data(), result.data, result.length);
    }
    if (!success) {
        camera::release();
        LOG_ERROR(TAG_CAM, "Photo save failed");
        return false;
    }

    if (!photoStore::commitId(id)) {
        camera::release();
        LOG_ERROR(TAG_CAM, "Photo id commit failed after durable write");
        return false;
    }

    // HOLD the frame: the preview is downscaled from this exact buffer, which
    // is what makes the two levels the same instant at the same exposure. It
    // costs nothing to hold — the next capture is blocked by this
    // single-threaded task being busy either way, not by frame ownership.
    // producePendingPreview() releases it on every path.
    //
    // (Was written when fb_count was 1. At cfg::CAMERA_FRAME_BUFFERS = 2 the
    // driver keeps refilling the OTHER buffer while this one is held, so the
    // hold is still safe — esp_camera_fb_get() marks a buffer in use until it
    // is returned — but the SD write below now runs against concurrent capture
    // DMA into PSRAM. If [SAVED] timing regresses on the bench, that is the
    // first thing to look at.)
    s_pendingPreview.id = id;
    s_pendingPreview.data = result.data;
    s_pendingPreview.len = result.length;
    s_pendingPreview.takenAt = takenAt;
    s_pendingPreview.utcOffset = clock.offset;
    s_pendingPreview.valid = true;

    outId = id;
    outTakenAt = takenAt;
    if (takenAt != 0) {
        LOG_INFO(TAG_CAM, "[SAVED] %s (%zu bytes, taken_at %lu)", filename.data(),
                 result.length + app1Len, static_cast<unsigned long>(takenAt));
        char local[clockCodec::EXIF_DATETIME_LEN] = {};
        char offset[clockCodec::EXIF_OFFSET_LEN] = {};
        const auto localEpoch =
            static_cast<uint32_t>(static_cast<int64_t>(takenAt) + clock.offset * 60);
        if (clockCodec::formatExifDateTime(localEpoch, local, sizeof(local)) &&
            clockCodec::formatExifOffset(clock.offset, offset, sizeof(offset))) {
            LOG_INFO(TAG_CAM, "[EXIF] DateTimeOriginal %s %s", local, offset);
        }
    } else {
        LOG_INFO(TAG_CAM, "[SAVED] %s (%zu bytes, undated)", filename.data(), result.length);
    }
    return true;
}

// The single entry point on the photo_capture task: performs the attempt and
// emits EXACTLY ONE Status notification, and only when a central is subscribed.
//
// The subscribed check and the notify go through ONE call
// (bleConnectivity::notifyPhotoResult) deliberately. This runs on Core 1 while
// Core 0 can be tearing the BLE stack down, and a separate
// isCentralConnected()/isStatusSubscribed() pair followed by notifyPhoto()
// leaves a window in which the characteristics are freed between the check and
// the use — a cross-core use-after-free on the GATT server.
void runCaptureAttempt() {
    uint32_t id = 0;
    uint32_t takenAt = 0;
    const bool ok = capturePhotoToStorage(id, takenAt);
    // Published for the `POST /capture` waiter (handleHttpCaptureRequest) BEFORE
    // photoCaptureTask gives the done semaphore, so the waiter that the give
    // releases is guaranteed to read THIS attempt's result. Written on Core 1,
    // read on Core 0 — hence volatile.
    s_lastCaptureId.store(ok ? id : 0);
    s_lastCaptureTakenAt.store(ok ? takenAt : 0);
    s_lastCaptureOk.store(ok);
    // After the result fields, so a reader that sees the bump sees the result.
    s_completedAttempts.fetch_add(1);
    eventBus::publishPhotoResult(ok, id);
}

// Core-1 photo worker. Blocks on a task notification; each notify runs one
// capture attempt. Ordering matters: the done semaphore is given BEFORE
// s_captureInFlight clears, so a new requester that observes inFlight==false
// is guaranteed the previous give already happened — its drain-then-wait in
// request() cannot consume a stale give and return early.
// s_captureDoneSem is never null here: startTask() creates it
// before the task, and bails out without a task if the alloc fails.
// Downscale the held frame into a preview, then release the frame. Runs AFTER
// the capture result has been published to both transports and after
// s_captureInFlight has cleared, so it adds exactly zero to capture latency:
// POST /capture and PHOTO:<id> land at the same moment they land today.
void producePendingPreview() {
    if (!s_pendingPreview.valid) {
        camera::release();  // idempotent; covers every failure path above
        return;
    }
    // A CAPTURE that arrived during the SD write has already flipped
    // s_captureInFlight back to true and latched a task notification. Producing
    // a preview now would delay that capture by the whole decode, which the
    // contract forbids — so drop it and let that photo be served full. The
    // check is BEFORE the decode because jpg2rgb565() is a single
    // uninterruptible call; there is no mid-decode abort.
    if (s_captureGate.inFlight()) {
        LOG_INFO(TAG_CAM, "[PREVIEW] skipped — capture pending");
    } else if (previewStore::generate(s_pendingPreview.id, s_pendingPreview.data,
                                      s_pendingPreview.len, s_pendingPreview.takenAt,
                                      s_pendingPreview.utcOffset)) {
#if PHOTO_PREVIEW_PERSIST
        (void)previewStore::persist(s_pendingPreview.id);
#endif
    }
    s_pendingPreview.valid = false;
    s_pendingPreview.data = nullptr;
    s_pendingPreview.len = 0;
    s_pendingPreview.id = 0;
    s_pendingPreview.takenAt = 0;
    s_pendingPreview.utcOffset = 0;
    camera::release();
}

void photoCaptureTask(void* /*param*/) {
    LOG_INFO(TAG_CAM, "photo_capture task running on core %d", static_cast<int>(xPortGetCoreID()));
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        s_captureGate.workerStarted();
        runCaptureAttempt();
        xSemaphoreGive(s_captureDoneSem);
        s_captureGate.captureCompleted();
        // Strictly after the give and the clear — see producePendingPreview().
        producePendingPreview();
        batteryMonitor::endLoad();  // after held preview frame release, before drain succeeds
        s_captureGate.workerFinished();
    }
}

}  // namespace

// Post one capture to the Core-1 task. When waitForDone is true, block until
// the attempt finishes (wake-path / Wokwi ordering) for at most maxWaitMs.
// Returns false if the task is missing or a capture is already in flight /
// queued. The HTTP handler passes the tighter HTTP_CAPTURE_WAIT_TIMEOUT_MS
// (see Config.h) — the wake path keeps the full budget.
bool request(bool waitForDone, uint32_t maxWaitMs) {
    if (s_captureTaskHandle == nullptr) {
        LOG_ERROR(TAG_CAM, "photo_capture task not started");
        return false;
    }
    // USB MSC owns the SD card: refuse rather than let the attempt run and fail
    // deep in storage::saveFile(). feature.md §2 requires a refusal, not a
    // silent drop, so this is a WARNING the caller reports back as a failure.
    if (s_captureBlocked.load()) {
        LOG_WARNING(TAG_CAM, "CAPTURE refused — SD card is shared with a USB host");
        return false;
    }
    if (!s_captureGate.tryAccept()) {
        LOG_WARNING(TAG_CAM, "CAPTURE ignored — capture busy or shutdown intake closed");
        return false;
    }
    batteryMonitor::beginLoad();
    // Claim before notify so a concurrent BLE CAPTURE / button press sees busy.
    // tryAccept atomically owns the request until the worker publishes its result.
    // Drain the previous attempt's give (safe: inFlight==false above means the
    // worker already gave it) so the wait below is for *this* attempt.
    (void)xSemaphoreTake(s_captureDoneSem, 0);
    xTaskNotifyGive(s_captureTaskHandle);
    if (waitForDone) {
        // Bounded: a wedged SD/camera op on Core 1 must not park loopTask
        // forever with no watchdog left to break the deadlock.
        //
        // CHUNKED, not one 20 s take: this wait is now reachable from a `POST
        // /capture` handler inside loop(), and a single take that long consumes
        // two thirds of LOOP_TASK_WDT_TIMEOUT_S (30 s) without feeding the
        // watchdog — leaving 10 s for everything else in the tick and a real
        // risk of a panic-reboot on a merely slow capture. Same take-a-slice /
        // esp_task_wdt_reset() pattern as waitForIdle().
        constexpr uint32_t WAIT_SLICE_MS = 10;
        const uint32_t start = millis();
        bool done = false;
        while ((millis() - start) < maxWaitMs) {
            if (xSemaphoreTake(s_captureDoneSem, pdMS_TO_TICKS(WAIT_SLICE_MS)) == pdTRUE) {
                done = true;
                break;
            }
            cooperativeWait::wait(0, millis, delay);
            (void)esp_task_wdt_reset();  // legitimate long block; keep loopTask alive
        }
        if (!done) {
            LOG_WARNING(TAG_CAM, "Capture did not finish within %lu ms — continuing",
                        static_cast<unsigned long>(maxWaitMs));
        }
    }
    return true;
}

// Bounded wait for an in-flight Core-1 capture before deep sleep, so power is
// never yanked mid SD write (torn photo file / FAT corruption).
void waitForIdle() {
    if (!s_captureGate.inFlight()) {
        return;
    }
    LOG_INFO(TAG_SYS, "Waiting for in-flight capture before sleep");
    constexpr uint32_t MAX_WAIT_MS = 15000;
    const uint32_t start = millis();
    while (s_captureGate.inFlight() && (millis() - start) < MAX_WAIT_MS) {
        (void)esp_task_wdt_reset();  // legitimate long block; keep loopTask alive
        cooperativeWait::wait(10, millis, delay);
    }
    if (s_captureGate.inFlight()) {
        LOG_WARNING(TAG_SYS, "Capture still in flight after %lu ms — sleeping anyway",
                    static_cast<unsigned long>(MAX_WAIT_MS));
    }
}

// Camera gate for USB MSC, injected into usbMsc as function pointers (src/ is
// not compiled into `pio test`, so the module cannot `extern` these).
//
// pause: block new captures, then wait out any in-flight one. Returning before
// the Core-1 write finishes would hand a half-written photo to the host — the
// torn-file case feature.md §2 forbids. Same bounded, watchdog-fed shape as
// waitForIdle(); this runs on loopTask, which stays TWDT-subscribed here
// (unlike the sleep path, which has already released the watchdog).
void pauseForMsc() {
    s_captureBlocked.store(true);
    if (!s_captureGate.inFlight()) {
        return;
    }
    LOG_INFO(TAG_SYS, "Waiting for in-flight capture before sharing SD over USB");
    const uint32_t start = millis();
    while (s_captureGate.inFlight() && (millis() - start) < cfg::USB_MSC_CAPTURE_DRAIN_TIMEOUT_MS) {
        (void)esp_task_wdt_reset();  // legitimate long block; keep loopTask alive
        cooperativeWait::wait(10, millis, delay);
    }
    if (s_captureGate.inFlight()) {
        LOG_WARNING(TAG_SYS, "Capture still in flight after %lu ms — sharing anyway",
                    static_cast<unsigned long>(cfg::USB_MSC_CAPTURE_DRAIN_TIMEOUT_MS));
    }
}

void resumeAfterMsc() {
    s_captureBlocked.store(false);
    // A USB host has just had write access to the card, so a cached preview may
    // no longer correspond to its id — or to a photo that still exists. Drop
    // the lot; the thumb tier re-reads from the card, which is now authoritative.
    previewStore::clearAll("msc-resume");
}

void queue() {
    if (!s_captureGate.closed()) s_captureRequested.store(true);
}
bool closeAndDrain(uint32_t timeoutMs) {
    s_captureGate.close();
    s_captureRequested.store(false);
    const uint32_t start = millis();
    while (!s_captureGate.drained() && static_cast<uint32_t>(millis() - start) < timeoutMs) {
        cooperativeWait::wait(10, millis, delay);
    }
    return s_captureGate.drained();
}

bool isInFlight() { return s_captureGate.inFlight(); }

bool isQueued() { return s_captureRequested.load(); }

bool lastOk() { return s_lastCaptureOk.load(); }

uint32_t lastId() { return s_lastCaptureId.load(); }

uint32_t lastTakenAt() { return s_lastCaptureTakenAt.load(); }

uint32_t completedAttempts() { return s_completedAttempts.load(); }

void resetLastResult() {
    s_lastCaptureOk.store(false);
    s_lastCaptureId.store(0);
    s_lastCaptureTakenAt.store(0);
}

void processPending() {
    if (!s_captureRequested.load()) {
        return;
    }
    s_captureRequested.store(false);
    (void)request(/*waitForDone=*/false);
}

void captureBlocking() { (void)request(/*waitForDone=*/true); }

void startTask() {
    s_captureDoneSem = xSemaphoreCreateBinary();
    if (s_captureDoneSem == nullptr) {
        LOG_ERROR(TAG_CAM, "photo_capture done semaphore alloc failed");
        return;
    }
    const BaseType_t ok =
        xTaskCreatePinnedToCore(photoCaptureTask, "photo_capture", cfg::PHOTO_CAPTURE_TASK_STACK,
                                nullptr, static_cast<UBaseType_t>(cfg::PHOTO_CAPTURE_TASK_PRIORITY),
                                &s_captureTaskHandle, cfg::PHOTO_CAPTURE_TASK_CORE);
    if (ok != pdPASS) {
        s_captureTaskHandle = nullptr;
        LOG_ERROR(TAG_CAM, "photo_capture task alloc failed");
    }
}

}  // namespace capture
