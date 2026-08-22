#include "CaptureService.h"

#include <Arduino.h>
#include <SD_MMC.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

#include <array>

#include "BleConnectivity.h"
#include "CameraHandler.h"
#include "DeepSleep.h"
#include "Logger.h"
#include "PhotoStore.h"
#include "Storage.h"
#include "esp_task_wdt.h"

namespace capture {
namespace {

// Set from the NimBLE host task (GATT write callback), consumed on loop()
// which posts to the Core-1 photo_capture task. Camera + SD work must NOT run
// on the host task — its stack is 8 KB (CONFIG_BT_NIMBLE_HOST_TASK_STACK_SIZE)
// and already carries ~1 KB of logger frames. Funneling every capture through
// the dedicated task also makes "capture attempts are serialised" structural.
volatile bool s_captureRequested = false;
volatile bool s_captureInFlight = false;
// Latched by usbMsc's camera gate while a USB host owns the SD card. Written on
// loopTask, read on both cores, so it must not be cached in a register.
volatile bool s_captureBlocked = false;
// Result of the most recent Core-1 attempt, published by runCaptureAttempt()
// before the done semaphore is given. Read on Core 0 by the `POST /capture`
// handler, which is the only consumer (BLE learns the outcome via
// notifyPhotoResult instead).
volatile bool s_lastCaptureOk = false;
volatile uint32_t s_lastCaptureId = 0;
TaskHandle_t s_captureTaskHandle = nullptr;
SemaphoreHandle_t s_captureDoneSem = nullptr;
#if LOG_ENABLE_FILE
bool s_loggerFileStarted = false;
#endif

// Reserve -> capture -> store -> commit. Returns true and sets `outId` only
// when the JPEG is durably on the card. Runs on the Core-1 photo_capture task.
// The SD mutex is taken only around actual SD_MMC work (each storage:: helper
// locks internally; the exists/reconcile block below locks here) — holding it
// across camera::capture() or the NVS commit would stall Core-0 HTTP/logger
// for the whole frame-grab duration for no reason.
bool capturePhotoToStorage(uint32_t& outId) {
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

    const bool success = storage::saveFile(filename.data(), result.data, result.length);
    camera::release();
    if (!success) {
        LOG_ERROR(TAG_CAM, "Photo save failed");
        return false;
    }

    if (!photoStore::commitId(id)) {
        LOG_ERROR(TAG_CAM, "Photo id commit failed after durable write");
        return false;
    }

    outId = id;
    LOG_INFO(TAG_CAM, "[SAVED] %s (%zu bytes)", filename.data(), result.length);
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
    const bool ok = capturePhotoToStorage(id);
    // Published for the `POST /capture` waiter (handleHttpCaptureRequest) BEFORE
    // photoCaptureTask gives the done semaphore, so the waiter that the give
    // releases is guaranteed to read THIS attempt's result. Written on Core 1,
    // read on Core 0 — hence volatile.
    s_lastCaptureId = ok ? id : 0;
    s_lastCaptureOk = ok;
    bleConnectivity::notifyPhotoResult(ok, id);
}

// Core-1 photo worker. Blocks on a task notification; each notify runs one
// capture attempt. Ordering matters: the done semaphore is given BEFORE
// s_captureInFlight clears, so a new requester that observes inFlight==false
// is guaranteed the previous give already happened — its drain-then-wait in
// request() cannot consume a stale give and return early.
// s_captureDoneSem is never null here: startTask() creates it
// before the task, and bails out without a task if the alloc fails.
void photoCaptureTask(void* /*param*/) {
    LOG_INFO(TAG_CAM, "photo_capture task running on core %d", static_cast<int>(xPortGetCoreID()));
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        runCaptureAttempt();
        xSemaphoreGive(s_captureDoneSem);
        s_captureInFlight = false;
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
    if (s_captureBlocked) {
        LOG_WARNING(TAG_CAM, "CAPTURE refused — SD card is shared with a USB host");
        return false;
    }
    if (s_captureInFlight) {
        LOG_WARNING(TAG_CAM, "CAPTURE ignored — capture already in flight");
        return false;
    }
    // Claim before notify so a concurrent BLE CAPTURE / button press sees busy.
    s_captureInFlight = true;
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
        constexpr uint32_t WAIT_SLICE_MS = 500;
        const uint32_t start = millis();
        bool done = false;
        while ((millis() - start) < maxWaitMs) {
            if (xSemaphoreTake(s_captureDoneSem, pdMS_TO_TICKS(WAIT_SLICE_MS)) == pdTRUE) {
                done = true;
                break;
            }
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
    if (!s_captureInFlight) {
        return;
    }
    LOG_INFO(TAG_SYS, "Waiting for in-flight capture before sleep");
    constexpr uint32_t MAX_WAIT_MS = 15000;
    const uint32_t start = millis();
    while (s_captureInFlight && (millis() - start) < MAX_WAIT_MS) {
        (void)esp_task_wdt_reset();  // legitimate long block; keep loopTask alive
        delay(10);
    }
    if (s_captureInFlight) {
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
    s_captureBlocked = true;
    if (!s_captureInFlight) {
        return;
    }
    LOG_INFO(TAG_SYS, "Waiting for in-flight capture before sharing SD over USB");
    const uint32_t start = millis();
    while (s_captureInFlight && (millis() - start) < cfg::USB_MSC_CAPTURE_DRAIN_TIMEOUT_MS) {
        (void)esp_task_wdt_reset();  // legitimate long block; keep loopTask alive
        delay(10);
    }
    if (s_captureInFlight) {
        LOG_WARNING(TAG_SYS, "Capture still in flight after %lu ms — sharing anyway",
                    static_cast<unsigned long>(cfg::USB_MSC_CAPTURE_DRAIN_TIMEOUT_MS));
    }
}

void resumeAfterMsc() { s_captureBlocked = false; }

void queue() { s_captureRequested = true; }

bool isInFlight() { return s_captureInFlight; }

bool isQueued() { return s_captureRequested; }

bool lastOk() { return s_lastCaptureOk; }

uint32_t lastId() { return s_lastCaptureId; }

void resetLastResult() {
    s_lastCaptureOk = false;
    s_lastCaptureId = 0;
}

void processPending() {
    if (!s_captureRequested) {
        return;
    }
    s_captureRequested = false;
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
