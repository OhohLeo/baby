#include "HttpServer.h"

#include <ArduinoJson.h>
#include <AsyncJson.h>
#include <ESPAsyncWebServer.h>
#include <SD_MMC.h>
#include <WiFi.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <memory>

#include "BatteryMonitor.h"
#include "CameraHandler.h"
#include "CameraSettingsCodec.h"
#include "ClockCodec.h"
#include "Config.h"
#include "DeepSleep.h"
#include "EventBus.h"
#include "LoadAdmission.h"
#include "Logger.h"
#include "PhotoStore.h"
#include "PreviewStore.h"
#include "Storage.h"
#include "WallClock.h"
#include "WifiManager.h"

// STATIC, never new/delete. Three reasons, all load-bearing:
//   1. Destroying the server while AsyncTCP has in-flight callbacks on another
//      core is a use-after-free class that cannot exist if we never destroy.
//   2. AsyncEventSource clients hold pointers back into the handler.
//   3. AsyncWebServer::on() APPENDS. start() runs on every Wi-Fi bring-up and
//      stop() on every teardown, so a wifi -> ble -> wifi cycle would register
//      every route twice. Hence s_routesRegistered.
static AsyncWebServer s_server(80);
static AsyncEventSource s_events("/events");
static bool s_routesRegistered = false;
static bool serverRunning = false;

// Upload admission and its counted load reservation share a short critical
// section across AsyncTCP callbacks and loopTask stop/restart.
static batteryMonitor::LoadAdmission s_uploadLoad;

static httpServer::ActivityCallback s_activityCallback = nullptr;
static httpServer::TransferPowerHook s_transferPowerHook = nullptr;
static httpServer::TransportKindProvider s_transportKindProvider = nullptr;
static httpServer::TransportSwitchHandler s_transportSwitchHandler = nullptr;
static httpServer::CaptureHandler s_captureHandler = nullptr;
static httpServer::CaptureResultProbe s_captureResultProbe = nullptr;
static httpServer::SleepHandler s_sleepHandler = nullptr;
static httpServer::BatteryProvider s_batteryProvider = nullptr;
static httpServer::LogStreamControl s_logStreamControl = nullptr;

// Same shared allocation already needed by each photo response. Aliasing the
// value keeps the load active until every filler/disconnect owner releases it,
// including failures and overlapping transfers. Small telemetry never uses it.
template <typename T>
struct MeasuredTransfer {
    T value;
    explicit MeasuredTransfer(T initial = {}) : value(initial) { batteryMonitor::beginLoad(); }
    ~MeasuredTransfer() { batteryMonitor::endLoad(); }
};

// --- SSE listener bookkeeping ----------------------------------------------
//
// Capacity is bounded on purpose (contracts/http/openapi.yaml `GET /events`):
// the app opens one listener per screen and a browser reload can leak one until
// TCP keep-alive reaps it. An unbounded per-listener message queue on a stalled
// listener is the ONE way this feature can exhaust the heap, so the cap and
// SSE_MAX_QUEUED_MESSAGES are the wedged-consumer policy together.
static constexpr size_t kMaxEventClients = 2;
// Set by the handler filter immediately before the client is constructed, and
// consumed by onConnect. Safe despite looking racy: AsyncTCP dispatches requests
// on a single task, so the filter and the onConnect it precedes run back to back
// on the same call stack with no other request interleaved.
static bool s_pendingWantsLogs = false;
// The clients that asked for logs, by identity. A COUNT of all listeners cannot
// answer "did the last log listener leave" — the app keeps a status-only
// listener mounted for the whole Wi-Fi session, so a count-based test never
// reaches zero and the log feed runs forever.
static std::array<void*, kMaxEventClients> s_logClients{};
static uint32_t s_lastHeartbeatMs = 0;

// --- Deferred responses -----------------------------------------------------
//
// Two single-slot tables. Neither needs to be a queue: the capture gate rejects
// a concurrent capture outright, and a preview wait is reachable only while a
// generation for THAT id is in flight, so at most one request can ever be
// waiting on either.
struct PendingRequest {
    AsyncWebServerRequestPtr request;
    uint32_t id = 0;  // unused by the capture slot
    uint32_t deadlineMs = 0;
    // Written from the AsyncTCP task (Core 1) when a request is paused, read and
    // cleared from loopTask (Core 0). Same argument as the flags converted in
    // src/Transport.cpp: volatile stops the compiler caching it, it does not
    // order a cross-core store.
    std::atomic<bool> active{false};
};
static PendingRequest s_pendingCapture;
static PendingRequest s_pendingPreview;

// A THIRD slot, shared by the two routes that walk the card.
//
// Listing the photo directory and releasing a range of photos are both bounded
// but genuinely blocking, so neither may run on the AsyncTCP task — the same
// rule the preview wait obeys. They share one slot rather than taking one each
// because they are the same kind of work (walk the card, answer) and because
// two more single-slot tables would mean two more resolve branches in tick()
// and two more in stop(), for no behaviour the shared one lacks. A second
// request arriving while one is pending is answered 503 rather than queued:
// the caller retries, and a queue here would only let a slow card grow a
// backlog of sockets.
enum class SdJobKind : uint8_t { None, ListPhotos, ReleasePhotos };

struct PendingSdJob {
    AsyncWebServerRequestPtr request;
    SdJobKind kind = SdJobKind::None;
    uint32_t before = 0;  // ReleasePhotos, and the ListPhotos cursor
    uint32_t after = 0;   // ListPhotos
    uint32_t limit = 0;   // ListPhotos
    std::atomic<bool> active{false};
};
static PendingSdJob s_pendingSdJob;

static void servePhoto(AsyncWebServerRequest* request, uint32_t id, bool wantPreview);

static void noteActivity() {
    if (s_activityCallback != nullptr) {
        s_activityCallback();
    }
}

static const char* currentTransportKind() {
    return (s_transportKindProvider != nullptr) ? s_transportKindProvider()
                                                : wifiManager::transportKind();
}

static void sendError(AsyncWebServerRequest* request, int code, const char* error) {
    JsonDocument doc;
    doc["error"] = error;
    String body;
    serializeJson(doc, body);
    request->send(code, "application/json", body);
}

// X-Photo-Taken-At, when the capture time is known. Rides the 304 as well as
// the 200, at both levels of detail, like X-Photo-Size.
static void addTakenAt(AsyncWebServerResponse* response, uint32_t takenAt) {
    std::array<char, 12> value{};
    if (httpServer::formatTakenAtHeader(takenAt, value.data(), value.size())) {
        response->addHeader(cfg::HTTP_HEADER_PHOTO_TAKEN_AT, value.data());
    }
}

// --- Routes -----------------------------------------------------------------

static void handleHealth(AsyncWebServerRequest* request) {
    noteActivity();
    request->send(200, "application/json", "{\"status\":\"ok\"}");
}

static void handleBattery(AsyncWebServerRequest* request) {
    noteActivity();
    char response[128];
    if (!httpServer::renderBattery(response, sizeof(response))) {
        request->send(500, "application/json", "{}");
        return;
    }
    request->send(200, "application/json", response);
}

static void handleStatus(AsyncWebServerRequest* request) {
    noteActivity();
    JsonDocument doc;
    doc["mode"] = wifiManager::getMode() == wifiManager::WifiMode::STA       ? "STA"
                  : wifiManager::getMode() == wifiManager::WifiMode::HOTSPOT ? "HOTSPOT"
                                                                             : "IDLE";
    doc["current_transport"] = currentTransportKind();
    doc["ip"] = wifiManager::getIPAddress();
    doc["ssid"] = wifiManager::getSSID();
    doc["rssi"] = wifiManager::getRSSI();
    // Cached, NOT computed here. The figure needs the SD lock, and this handler
    // now runs on the AsyncTCP task: a blocking take would stall every other
    // connection including the SSE keep-alive. Sampled from loop() instead
    // (storage::refreshSdFreeBytes), which is honest because free space changes
    // on the order of photos, not milliseconds.
    doc["storage_free"] = storage::sdFreeBytesCached();

    String response;
    serializeJson(doc, response);
    request->send(200, "application/json", response);
}

// POST /upload. Two callbacks feed one state machine: multipart bodies arrive
// through the upload callback, `application/octet-stream` through the raw body
// callback. The sync server funnelled both through one HTTPUpload machine; async
// splits them, so both are wired to the helpers below.
//
// The hazard that used to shape this handler is GONE. The old comment described
// `_uploadReadByte` spinning `while (!client.available() && client.connected())`,
// which never terminates on a half-open socket — that is why the SD mutex could
// not be held across an upload. Async is event-driven and has no blocking socket
// read at all. The per-phase locking is kept because it is still correct and each
// phase is bounded work on the card, but the constraint that forced it is gone.
namespace {

struct UploadState {
    File file;
    String path;
    bool failed = false;
    // Which request owns the open file. A rejected request must be ignored for
    // ALL of its chunks, not just the first — the guard below runs once, but the
    // body keeps arriving.
    AsyncWebServerRequest* owner = nullptr;
};
UploadState s_upload;

void uploadBegin(AsyncWebServerRequest* request, const String& filename) {
    s_upload.failed = false;
    s_upload.path = "";
    s_upload.owner = request;

    storage::SdLock guard;
    if (!guard.held()) {
        s_upload.failed = true;
        LOG_ERROR(TAG_HTTP, "Upload: SD bus busy, refusing upload");
        return;
    }
    // SD_MMC.open(FILE_WRITE) does not create parent directories, so a write to
    // a missing dir silently fails.
    if (!storage::ensureDir(cfg::UPLOAD_DIR)) {
        s_upload.failed = true;
        LOG_ERROR(TAG_HTTP, "Upload: cannot create %s", cfg::UPLOAD_DIR);
        return;
    }
    // The cached figure, not a fresh totalBytes()-usedBytes(): that walks the
    // FAT under the card lock, and this handler runs on the AsyncTCP task where
    // a blocking take stalls every other connection (see Storage.h). A 0 means
    // "never sampled", which must not be read as "card full" — let the upload
    // proceed and rely on the short-write check to catch a genuinely full card.
    const uint64_t freeSpace = storage::sdFreeBytesCached();
    if (freeSpace > 0 && freeSpace < cfg::HTTP_CHUNK_SIZE) {
        s_upload.failed = true;
        LOG_ERROR(TAG_HTTP, "Upload: insufficient storage (%llu bytes free)",
                  static_cast<unsigned long long>(freeSpace));
        return;
    }
    s_upload.path = String(cfg::UPLOAD_DIR) + "/" + String(millis()) + "_" +
                    (filename.length() > 0 ? filename : String("upload.bin"));
    s_upload.file = SD_MMC.open(s_upload.path, FILE_WRITE);
    if (!s_upload.file) {
        s_upload.failed = true;
        LOG_ERROR(TAG_HTTP, "Upload: cannot open %s for writing", s_upload.path.c_str());
        return;
    }
    LOG_INFO(TAG_HTTP, "Upload started: %s", s_upload.path.c_str());
}

void uploadWrite(const uint8_t* data, size_t len) {
    if (!s_upload.file || s_upload.failed) {
        return;
    }
    storage::SdLock guard;
    if (!guard.held()) {
        s_upload.failed = true;
        LOG_ERROR(TAG_HTTP, "Upload: SD bus busy mid-stream, aborting");
        return;
    }
    if (s_upload.file.write(data, len) < len) {
        s_upload.failed = true;
        LOG_ERROR(TAG_HTTP, "Upload: short write — storage full");
    }
}

void uploadFinish(AsyncWebServerRequest* request, size_t total) {
    const String finishedPath = s_upload.path;
    {
        storage::SdLock guard;
        if (s_upload.file) {
            s_upload.file.close();
        }
        if (s_upload.failed && s_upload.path.length() > 0 && SD_MMC.exists(s_upload.path)) {
            SD_MMC.remove(s_upload.path);
        }
    }
    // Retire the path BEFORE responding so the onDisconnect cleanup below is a
    // no-op for a client that drops right after a successful transfer — it must
    // never erase the file this response reports as stored.
    s_upload.path = "";
    s_upload.owner = nullptr;
    s_uploadLoad.release(request);
    if (s_upload.failed) {
        sendError(request, 507, "storage full");
        return;
    }
    JsonDocument doc;
    doc["filename"] = finishedPath;
    doc["size"] = total;
    String response;
    serializeJson(doc, response);
    request->send(200, "application/json", response);
    LOG_INFO(TAG_HTTP, "Upload complete: %s (%zu bytes)", finishedPath.c_str(), total);
}

// There is no UPLOAD_FILE_ABORTED callback in async; a client that vanishes
// mid-transfer surfaces as a disconnect instead.
void uploadAbort(AsyncWebServerRequest* request) {
    // A completed request can disconnect after the next upload already owns
    // this slot. It must not close/remove the new request's file or owner.
    if (s_upload.owner != request) return;
    storage::SdLock guard;
    if (s_upload.file) {
        s_upload.file.close();
    }
    // A non-empty path here means the transfer never finished, so what is on the
    // card is partial and must go. After a completed upload the path is empty
    // and there is nothing — crucially, nothing — to delete.
    if (s_upload.path.length() > 0) {
        if (SD_MMC.exists(s_upload.path)) {
            SD_MMC.remove(s_upload.path);
        }
        LOG_WARNING(TAG_HTTP, "Upload aborted — removed partial %s", s_upload.path.c_str());
    }
    s_upload.path = "";
    s_upload.owner = nullptr;
    s_uploadLoad.release(request);
}

}  // namespace

static void handleUploadChunk(AsyncWebServerRequest* request, const String& filename, size_t index,
                              uint8_t* data, size_t len, bool final) {
    if (index == 0) {
        noteActivity();
        // Enforce, not merely assert, single-upload semantics. Under the sync
        // server two concurrent uploads were structurally impossible, so the
        // shared File handle was safe; under async they are trivially possible
        // and would interleave into the same handle.
        if (!s_uploadLoad.acquire(request)) {
            sendError(request, 409, "UPLOAD_IN_PROGRESS");
            return;
        }
        request->onDisconnect([request]() { uploadAbort(request); });
        uploadBegin(request, filename);
    }
    if (s_upload.owner != request) {
        return;  // rejected at index 0, or a stray chunk after teardown
    }
    uploadWrite(data, len);
    if (final) {
        uploadFinish(request, index + len);
    }
}

static void handleUploadBody(AsyncWebServerRequest* request, uint8_t* data, size_t len,
                             size_t index, size_t total) {
    if (index == 0) {
        noteActivity();
        if (!s_uploadLoad.acquire(request)) {
            sendError(request, 409, "UPLOAD_IN_PROGRESS");
            return;
        }
        request->onDisconnect([request]() { uploadAbort(request); });
        uploadBegin(request, "upload.bin");
    }
    if (s_upload.owner != request) {
        return;  // rejected at index 0, or a stray chunk after teardown
    }
    uploadWrite(data, len);
    if (index + len >= total) {
        uploadFinish(request, total);
    }
}

// Stream a pinned preview straight out of PSRAM. No SdLock and no File handle,
// which is exactly what lets a cached preview be served while a USB host owns
// the card.
static void sendPreview(AsyncWebServerRequest* request, uint32_t id,
                        const previewStore::Handle& preview) {
    std::array<char, 40> etag{};
    snprintf(etag.data(), etag.size(), "\"p%u-p-%u\"", static_cast<unsigned int>(id),
             static_cast<unsigned int>(preview.len));

    if (request->hasHeader("If-None-Match") && request->header("If-None-Match") == etag.data()) {
        previewStore::Handle copy = preview;
        previewStore::release(copy);
        AsyncWebServerResponse* notModified = request->beginResponse(304);
        notModified->addHeader("ETag", etag.data());
        notModified->addHeader("Cache-Control", cfg::HTTP_PREVIEW_CACHE_CONTROL);
        // Rides the 304 too: a client whose entire substitution test is "is this
        // header `preview`?" would otherwise misread every revalidation as a
        // fallback to the full photo.
        notModified->addHeader(cfg::HTTP_HEADER_PHOTO_SIZE, cfg::HTTP_PHOTO_SIZE_PREVIEW);
        addTakenAt(notModified, preview.takenAt);
        request->send(notModified);
        return;
    }

    // The handle is PINNED PSRAM that must outlive the transfer, so it is
    // captured by the filler and released on disconnect. Deliberately NOT the
    // raw-pointer beginResponse overload: whether that one copies is
    // version-dependent, and guessing wrong here is a use-after-free.
    auto owner = std::make_shared<MeasuredTransfer<previewStore::Handle>>(preview);
    std::shared_ptr<previewStore::Handle> held(owner, &owner->value);
    AsyncWebServerResponse* response =
        request->beginResponse(cfg::HTTP_CONTENT_TYPE_JPEG, preview.len,
                               [held](uint8_t* buffer, size_t maxLen, size_t index) -> size_t {
                                   if (index >= held->len) {
                                       return 0;
                                   }
                                   const size_t remaining = held->len - index;
                                   const size_t toCopy = std::min(remaining, maxLen);
                                   memcpy(buffer, held->data + index, toCopy);
                                   return toCopy;
                               });
    response->addHeader("ETag", etag.data());
    response->addHeader("Cache-Control", cfg::HTTP_PREVIEW_CACHE_CONTROL);
    response->addHeader(cfg::HTTP_HEADER_PHOTO_SIZE, cfg::HTTP_PHOTO_SIZE_PREVIEW);
    addTakenAt(response, held->takenAt);
    request->onDisconnect([held]() {
        previewStore::Handle copy = *held;
        previewStore::release(copy);
    });
    request->send(response);
    LOG_INFO(TAG_HTTP, "Preview %u queued: %zu bytes (RSSI %d dBm, heap %u)",
             static_cast<unsigned int>(id), held->len, static_cast<int>(WiFi.RSSI()),
             static_cast<unsigned int>(ESP.getFreeHeap()));
}

// Everything after the tier-0 wait. Split out so the deferred path (tick()) can
// re-enter at exactly this point once the generation finishes.
static void servePhoto(AsyncWebServerRequest* request, uint32_t id, bool wantPreview) {
    if (wantPreview) {
        // TIER 1 — PSRAM LRU. TIER 2 — the thumb on the card, promoted into the
        // LRU so the next open is a tier-1 hit.
        previewStore::Handle preview = previewStore::acquire(id);
        if (!preview.valid) {
            preview = previewStore::acquireFromStorage(id);
        }
        if (preview.valid) {
            sendPreview(request, id, preview);
            return;
        }
        // TIER 3 — no preview anywhere. Never an error: fall through to full.
        LOG_INFO(TAG_HTTP, "Preview %u miss — serving full", static_cast<unsigned int>(id));
    }

    if (!storage::ensureMounted()) {
        sendError(request, 503, "storage unavailable");
        return;
    }

    std::array<char, cfg::FILENAME_BUF_SIZE> path{};
    deepsleep::generateFilename(path.data(), path.size(), static_cast<int32_t>(id));

    auto owner = std::make_shared<MeasuredTransfer<File>>();
    std::shared_ptr<File> file(owner, &owner->value);
    size_t expected = 0;
    uint32_t takenAt = 0;
    {
        storage::SdLock guard;
        if (!guard.held()) {
            sendError(request, 503, "storage busy");
            return;
        }
        if (!SD_MMC.exists(path.data())) {
            sendError(request, 404, "photo not found");
            return;
        }
        *file = SD_MMC.open(path.data(), FILE_READ);
        if (!*file) {
            sendError(request, 503, "storage unavailable");
            return;
        }
        expected = file->size();
        // The capture time is read back from the file's own EXIF, under the
        // lock already held and on the handle already open — the file is the
        // single source of truth, so this header, the listing and the EXIF
        // agree by construction. One sector, 256 B of this task's stack.
        std::array<uint8_t, cfg::EXIF_SCAN_BYTES> head{};
        const int n = file->read(head.data(), head.size());
        if (!file->seek(0)) {
            file->close();
            sendError(request, 503, "storage unavailable");
            return;
        }
        if (n <= 0 || !clockCodec::findExifTakenAt(head.data(), static_cast<size_t>(n), takenAt)) {
            takenAt = 0;
        }
    }

    // A photo id's file is written exactly once per capture, so id+size is a
    // stable validator.
    std::array<char, 40> etag{};
    snprintf(etag.data(), etag.size(), "\"p%u-%u\"", static_cast<unsigned int>(id),
             static_cast<unsigned int>(expected));

    if (request->hasHeader("If-None-Match") && request->header("If-None-Match") == etag.data()) {
        {
            storage::SdLock guard;
            file->close();
        }
        AsyncWebServerResponse* notModified = request->beginResponse(304);
        notModified->addHeader("ETag", etag.data());
        notModified->addHeader("Cache-Control", "no-cache");
        notModified->addHeader(cfg::HTTP_HEADER_PHOTO_SIZE, cfg::HTTP_PHOTO_SIZE_FULL);
        addTakenAt(notModified, takenAt);
        request->send(notModified);
        return;
    }

    // The filler writes STRAIGHT INTO the library's buffer, so the old shared
    // 16 KB .bss chunk is gone along with the "one connection at a time" premise
    // that made it race-free.
    //
    // The SD lock is still taken per chunk and never held across a socket write:
    // network back-pressure stays off the card bus. What changed is the failure
    // branch — returning 0 from a filler means END OF BODY, which under a known
    // Content-Length hands the client a truncated JPEG with a correct length
    // header. RESPONSE_TRY_AGAIN is the sentinel for "no data right now".
    // By value, not a shared_ptr: a heap allocation plus refcount traffic to
    // carry four bytes, and it pushed the closure past std::function's
    // small-buffer size, forcing a second allocation per photo request.
    const uint32_t startMs = millis();
    AsyncWebServerResponse* response = request->beginResponse(
        cfg::HTTP_CONTENT_TYPE_JPEG, expected,
        [file, id, startMs](uint8_t* buffer, size_t maxLen, size_t /*index*/) -> size_t {
            // The deadline no longer guards the loop-task watchdog — nothing in
            // this path runs on loopTask any more. It bounds RESOURCES: a wedged
            // client otherwise holds an open File handle and an lwIP PCB for as
            // long as it likes.
            if (millis() - startMs > cfg::HTTP_TRANSFER_DEADLINE_MS) {
                LOG_WARNING(TAG_HTTP, "Photo %u transfer deadline — dropping wedged client",
                            static_cast<unsigned int>(id));
                return 0;
            }
            storage::SdLock guard;
            if (!guard.held()) {
                return RESPONSE_TRY_AGAIN;  // NOT 0 — see above
            }
            const int read = file->read(buffer, maxLen);
            return read > 0 ? static_cast<size_t>(read) : 0;
        });
    response->addHeader("ETag", etag.data());
    response->addHeader("Cache-Control", "no-cache");
    response->addHeader(cfg::HTTP_HEADER_PHOTO_SIZE, cfg::HTTP_PHOTO_SIZE_FULL);
    addTakenAt(response, takenAt);
    // The File handle now outlives the handler, so it must be closed here as
    // well as on the final chunk — a leak across a client abort is a genuinely
    // new failure mode that the synchronous version could not have.
    request->onDisconnect([file]() {
        storage::SdLock guard;
        if (*file) {
            file->close();
        }
    });
    request->send(response);
}

// One bounded unsigned query argument, or `fallback` when absent or malformed.
// An unparseable value is treated as absent rather than rejected, matching how
// `?size=` already handles a value it does not know: a client bug should not
// invent an error the contract does not describe.
static uint32_t uintArg(AsyncWebServerRequest* request, const char* name, uint32_t fallback,
                        uint32_t maxValue) {
    if (!request->hasParam(name)) {
        return fallback;
    }
    const String raw = request->getParam(name)->value();
    if (raw.length() == 0 || raw.length() > 6) {
        return fallback;
    }
    for (size_t i = 0; i < raw.length(); ++i) {
        if (isdigit(static_cast<unsigned char>(raw[i])) == 0) {
            return fallback;
        }
    }
    const uint32_t value = static_cast<uint32_t>(raw.toInt());
    return (value > maxValue) ? maxValue : value;
}

// Claim the shared card-walking slot, or answer 503. Returns false when the
// caller must stop — the response has already been sent in that case.
static bool claimSdJob(AsyncWebServerRequest* request, SdJobKind kind) {
    if (s_pendingSdJob.active.load()) {
        sendError(request, 503, "SD_BUSY");
        return false;
    }
    s_pendingSdJob.request = request->pause();
    s_pendingSdJob.kind = kind;
    s_pendingSdJob.active.store(true);
    return true;
}

// GET /photos — the index. Identifiers and sizes only; never pixels.
static void handleGetPhotoIndex(AsyncWebServerRequest* request) {
    noteActivity();
    s_pendingSdJob.after = uintArg(request, "after", 0, cfg::PHOTO_ID_MAX);
    s_pendingSdJob.before = uintArg(request, "before", 0, cfg::PHOTO_ID_MAX);
    s_pendingSdJob.limit =
        uintArg(request, "limit", cfg::PHOTO_INDEX_PAGE_MAX, cfg::PHOTO_INDEX_PAGE_MAX);
    (void)claimSdJob(request, SdJobKind::ListPhotos);
}

// DELETE /photos?before=<id> — the client says what it has safely stored, and
// the card gets the space back.
static void handleDeletePhotos(AsyncWebServerRequest* request) {
    noteActivity();
    s_pendingSdJob.before = uintArg(request, "before", 0, cfg::PHOTO_ID_MAX);
    (void)claimSdJob(request, SdJobKind::ReleasePhotos);
}

static void handleGetPhoto(AsyncWebServerRequest* request) {
    noteActivity();
    if (s_transferPowerHook != nullptr) {
        s_transferPowerHook();
    }
    // Suffix parsing rather than a path template: pathArg() needs
    // -D ASYNCWEBSERVER_REGEX, which drags std::regex onto an embedded target
    // for a single numeric segment. photoStore::parseId already rejects the
    // empty suffix, so `GET /photos` keeps answering 400 with no route of its own.
    // The prefix matcher catches `/photos` as well as `/photos/<id>`, and the
    // bare form is the index rather than a malformed id. Branching here keeps
    // one route registration: a second `on("/photos", ...)` would depend on
    // which matcher the server consults first, which is not a thing to rely on.
    if (request->url() == "/photos") {
        handleGetPhotoIndex(request);
        return;
    }

    String raw = request->url();
    const int slash = raw.lastIndexOf('/');
    raw = (slash >= 0) ? raw.substring(slash + 1) : String();
    uint32_t id = 0;
    if (!photoStore::parseId(raw.c_str(), id)) {
        sendError(request, 400, "invalid photo id");
        return;
    }

    // An unrecognised size is treated as `full`: an invalid enum is a client
    // bug, and answering 400 would create an error that only exists because of
    // this parameter.
    String sizeArg;
    if (request->hasParam(cfg::HTTP_ARG_PHOTO_SIZE)) {
        sizeArg = request->getParam(cfg::HTTP_ARG_PHOTO_SIZE)->value();
    }
    const bool wantPreview = sizeArg == cfg::HTTP_PHOTO_SIZE_PREVIEW;
    if (!wantPreview && sizeArg.length() > 0 && sizeArg != cfg::HTTP_PHOTO_SIZE_FULL) {
        LOG_WARNING(TAG_HTTP, "Unknown size '%s' — serving full", sizeArg.c_str());
    }

    // TIER 0 — the app requests the preview shortly after the capture response,
    // so the common case is hit-in-progress, and this wait is what buys the
    // sub-second picture. It is up to 1.5 s of blocking, which MUST NOT happen on
    // the AsyncTCP task, so the request is paused and resumed from loop()
    // instead. Behaviour is otherwise identical, including the tiers running
    // before the mount check so a cached preview survives USB MSC.
    if (wantPreview && previewStore::isGenerating(id)) {
        if (!s_pendingPreview.active.load()) {
            s_pendingPreview.request = request->pause();
            s_pendingPreview.id = id;
            s_pendingPreview.deadlineMs = millis() + cfg::HTTP_PREVIEW_WAIT_TIMEOUT_MS;
            s_pendingPreview.active.store(true);
            return;
        }
        // Reachable only if the "at most one waiter per generation" invariant
        // were violated; serve what is on hand rather than dropping the request.
        LOG_WARNING(TAG_HTTP, "Preview %u wait slot busy — serving without the wait",
                    static_cast<unsigned int>(id));
    }
    servePhoto(request, id, wantPreview);
}

// GET /perftest?bytes=N — CONTRACT-FREE diagnostic (deliberately not in
// contracts/http/openapi.yaml): streams a generated pattern straight from RAM,
// no SD involved. Comparing it against GET /photos/<id> splits "the radio/TCP is
// slow" from "the SD path is slow" in one bench session — which is exactly the
// measurement needed to decide whether the smaller async chunk size costs
// anything real.
static void handleGetPerftest(AsyncWebServerRequest* request) {
    noteActivity();
    if (s_transferPowerHook != nullptr) {
        s_transferPowerHook();
    }
    constexpr size_t kMinBytes = 64 * 1024;
    constexpr size_t kMaxBytes = 4 * 1024 * 1024;
    constexpr size_t kDefaultBytes = 256 * 1024;
    size_t total = kDefaultBytes;
    if (request->hasParam("bytes")) {
        const long requested = request->getParam("bytes")->value().toInt();
        if (requested > 0) {
            total = static_cast<size_t>(requested);
        }
    }
    total = std::min(kMaxBytes, std::max(kMinBytes, total));

    auto load = std::make_shared<MeasuredTransfer<uint8_t>>();
    request->send("application/octet-stream", total,
                  [total, load](uint8_t* buffer, size_t maxLen, size_t index) -> size_t {
                      if (index >= total) {
                          return 0;
                      }
                      const size_t toWrite = std::min(total - index, maxLen);
                      for (size_t i = 0; i < toWrite; ++i) {
                          buffer[i] = static_cast<uint8_t>(index + i);
                      }
                      return toWrite;
                  });
}

// POST /bluetooth — HTTP parity for the BLE SWITCH:ble opcode. Bodiless ON
// PURPOSE: a POST without a Content-Type is a CORS-simple request, so the
// browser UI (Expo web) sends it straight away instead of preflighting with
// OPTIONS first — the old `/transport` JSON body forced a preflight this server
// answered 404, and the web switch never happened. That property is client-side
// and survives the move to async unchanged; do not add a body handler here.
static void handlePostBluetooth(AsyncWebServerRequest* request) {
    noteActivity();
    if (s_transportSwitchHandler == nullptr) {
        sendError(request, 503, "transport switching unavailable");
        return;
    }

    static const String kKind("ble");
    const httpServer::TransportSwitchOutcome outcome = s_transportSwitchHandler(kKind);
    switch (outcome) {
        case httpServer::TransportSwitchOutcome::UnknownKind:
            sendError(request, 400, "unknown transport");
            return;
        case httpServer::TransportSwitchOutcome::SwitchInProgress:
            sendError(request, 409, "SWITCH_IN_PROGRESS");
            return;
        case httpServer::TransportSwitchOutcome::CaptureInProgress:
            sendError(request, 409, "CAPTURE_IN_PROGRESS");
            return;
        case httpServer::TransportSwitchOutcome::UploadInProgress:
            sendError(request, 409, "UPLOAD_IN_PROGRESS");
            return;
        case httpServer::TransportSwitchOutcome::Failed:
            sendError(request, 503, "SWITCH_FAILED");
            return;
        case httpServer::TransportSwitchOutcome::Switching:
        case httpServer::TransportSwitchOutcome::AlreadyActive: {
            JsonDocument out;
            out["transport"] = kKind;
            out["state"] =
                (outcome == httpServer::TransportSwitchOutcome::Switching) ? "switching" : "active";
            String response;
            serializeJson(out, response);
            request->send(200, "application/json", response);
            return;
        }
    }
}

// POST /capture — starts the attempt and PAUSES the request; tick() resolves it
// from loop() once the Core-1 worker reports a result. Nothing waits on the
// AsyncTCP task, so a capture no longer starves every other connection.
static void handlePostCapture(AsyncWebServerRequest* request) {
    noteActivity();
    if (s_captureHandler == nullptr || s_captureResultProbe == nullptr) {
        sendError(request, 503, "capture unavailable");
        return;
    }
    if (s_pendingCapture.active.load()) {
        sendError(request, 409, "CAPTURE_IN_PROGRESS");
        return;
    }
    switch (s_captureHandler()) {
        case httpServer::CaptureOutcome::InFlight:
            sendError(request, 409, "CAPTURE_IN_PROGRESS");
            return;
        case httpServer::CaptureOutcome::Failed:
            sendError(request, 503, "CAPTURE_FAILED");
            return;
        case httpServer::CaptureOutcome::Ok:
            break;
    }
    s_pendingCapture.request = request->pause();
    s_pendingCapture.deadlineMs = millis() + cfg::HTTP_CAPTURE_WAIT_TIMEOUT_MS;
    s_pendingCapture.active.store(true);
}

// Serialise the settings in force. Shared by GET and by a successful PUT: the
// contract says a write echoes what is NOW in force, because the device may
// clamp a value whose wire range is wider than the fitted sensor supports.
static void sendCameraSettings(AsyncWebServerRequest* request) {
    const camera::Settings s = camera::settings();
    const char* freq = cameraCodec::lightFrequency(s.lightFrequency);
    const char* low = cameraCodec::lowLight(s.lowLight);
    const char* orient = cameraCodec::orientation(s.orientation);
    if (freq == nullptr || low == nullptr || orient == nullptr) {
        sendError(request, 503, "CAMERA_UNAVAILABLE");
        return;
    }

    JsonDocument out;
    out["light_frequency"] = freq;
    out["exposure_bias"] = s.exposureBias;
    out["low_light"] = low;
    out["orientation"] = orient;
    out["sensor"] = camera::profileName();
    char res[16];
    snprintf(res, sizeof(res), "%ux%u", static_cast<unsigned>(camera::frameWidth()),
             static_cast<unsigned>(camera::frameHeight()));
    out["resolution"] = res;
    out["jpeg_quality"] = camera::jpegQuality();

    String response;
    serializeJson(out, response);
    request->send(200, "application/json", response);
}

static void handleGetCamera(AsyncWebServerRequest* request) {
    noteActivity();
    sendCameraSettings(request);
}

// PUT /camera — apply a partial update. Reads the CURRENT settings and overlays
// only the fields present in the body, which is what makes omitted fields "leave
// unchanged" without the client read-modify-writing. Validation is
// all-or-nothing: the overlay is built on a copy, so a bad field in a
// multi-field body leaves the device exactly as it was.
static void handlePutCamera(AsyncWebServerRequest* request, JsonVariant& body) {
    noteActivity();
    if (!body.is<JsonObject>()) {
        sendError(request, 400, "INVALID_JSON");
        return;
    }

    camera::Settings next = camera::settings();
    for (JsonPair kv : body.as<JsonObject>()) {
        const char* key = kv.key().c_str();
        // exposure_bias is the one numeric field; render it back to a token so
        // the whole body goes through the same strict parser the BLE path uses
        // and the two cannot diverge on what they accept.
        char token[16];
        if (kv.value().is<int>()) {
            snprintf(token, sizeof(token), "%d", kv.value().as<int>());
        } else if (kv.value().is<const char*>()) {
            const char* v = kv.value().as<const char*>();
            if (v == nullptr || strlen(v) >= sizeof(token)) {
                sendError(request, 400, "INVALID_VALUE");
                return;
            }
            snprintf(token, sizeof(token), "%s", v);
        } else {
            sendError(request, 400, "INVALID_VALUE");
            return;
        }
        if (!cameraCodec::applyKeyValue(next, key, token)) {
            sendError(request, 400, "INVALID_VALUE");
            return;
        }
    }

    if (!camera::applySettings(next)) {
        sendError(request, 400, "INVALID_VALUE");
        return;
    }
    sendCameraSettings(request);
}

// POST /sleep. RESPOND FIRST, SLEEP LATER — and async makes that stronger, not
// weaker: the response is queued before anything else runs. The injected backend
// only records the request; loop() runs the sequence on its next tick.
static void handlePostSleep(AsyncWebServerRequest* request) {
    noteActivity();
    if (s_sleepHandler == nullptr) {
        sendError(request, 500, "sleep unavailable");
        return;
    }
    if (s_sleepHandler() == httpServer::SleepOutcome::Refused) {
        sendError(request, 500, "SLEEP_REFUSED");
        return;
    }
    request->send(200, "application/json", "{\"status\":\"sleeping\"}");
}

// GET /clock / POST /clock?utc=&utc_offset= — HTTP parity for GET_CLOCK and
// SET_CLOCK:. Both answer with the ClockState now in force, built from
// wallClock::now() rather than echoed from the request.
static void sendClockState(AsyncWebServerRequest* request) {
    const wallClock::State st = wallClock::now();
    std::array<char, 64> body{};
    if (httpServer::renderClockState(st.known, st.utc, st.offset, body.data(), body.size()) == 0) {
        sendError(request, 500, "CLOCK_UNAVAILABLE");
        return;
    }
    request->send(200, "application/json", body.data());
}

static void handleGetClock(AsyncWebServerRequest* request) {
    noteActivity();
    sendClockState(request);
}

// BODILESS ON PURPOSE, like POST /bluetooth: both values ride the query string,
// so a browser sends it CORS-simple with no OPTIONS preflight. hasParam() with
// its default `post = false` reads the QUERY only. Runs on the AsyncTCP task:
// wallClock::set() does no I/O (NVS / RTC writes are deferred to loop()).
static void handlePostClock(AsyncWebServerRequest* request) {
    noteActivity();
    const char* utc =
        request->hasParam("utc") ? request->getParam("utc")->value().c_str() : nullptr;
    const char* offset = request->hasParam("utc_offset")
                             ? request->getParam("utc_offset")->value().c_str()
                             : nullptr;
    uint32_t u = 0;
    int16_t o = 0;
    if (!httpServer::parseClockQuery(utc, offset, u, o) || !wallClock::set(u, o)) {
        // The clock is left exactly as it was (wallClock::set validates again
        // and changes nothing on failure).
        sendError(request, 400, "INVALID_CLOCK");
        return;
    }
    sendClockState(request);
}

static void handleNotFound(AsyncWebServerRequest* request) {
    noteActivity();
    // Belt-and-braces beside AsyncCorsMiddleware. Kept because the history is
    // specific: a preflight this server answered 404 made the web transport
    // switch silently never fire, and a browser reads a 404 preflight as
    // "request forbidden".
    if (request->method() == HTTP_OPTIONS) {
        AsyncWebServerResponse* response = request->beginResponse(204);
        response->addHeader("Access-Control-Max-Age", "600");
        request->send(response);
        return;
    }
    sendError(request, 404, "not found");
}

// --- SSE --------------------------------------------------------------------

// Strips the trailing '\n' the drain appends. SSE framing is
// `data: <payload>\n\n`, so a payload ending in a newline produces a spurious
// blank line — and contracts/http/openapi.yaml already defines LogStreamEvent as
// the BLE payload "minus the BLE trailing \n". Stripping here rather than in the
// drain is what keeps that a BLE contract while making the HTTP one literally
// true.
//
// MUST NEVER CALL LOG_*: a failure logged through logger::log would re-enter the
// ring this line just came off.
static bool anyLogClients() {
    for (void* slot : s_logClients) {
        if (slot != nullptr) {
            return true;
        }
    }
    return false;
}

bool httpServer::sseLogLine(char* line, size_t len) {
    if (!serverRunning || !anyLogClients()) {
        return false;
    }
    size_t effective = len;
    while (effective > 0 && line[effective - 1] == '\n') {
        --effective;
    }
    if (effective == 0) {
        return true;  // nothing to send, but not a drop
    }
    // In place: the drain hands us its own mutable line buffer and the trailing
    // newline is the only byte we do not want, so overwriting it with the
    // terminator avoids a memset and a memcpy per line on the log firehose.
    line[effective] = '\0';
    return s_events.send(line, "log_stream");
}

static void onEventClientConnect(AsyncEventSourceClient* client) {
    const bool wantsLogs = s_pendingWantsLogs;
    s_pendingWantsLogs = false;

    // >=, not >: the library invokes this callback before adding the client to
    // its list (AsyncEventSource::_addClient), so `count()` is the number of
    // clients ALREADY attached, not including this one.
    if (s_events.count() >= kMaxEventClients) {
        LOG_WARNING(TAG_HTTP, "SSE client limit (%zu) reached — closing", kMaxEventClients);
        client->close();
        return;
    }

    // THE SNAPSHOT IS NOT OPTIONAL. CONNECTED:, WIFI_READY: and TRANSPORT:wifi_*
    // are all emitted by the Wi-Fi bring-up BEFORE this server starts, so no SSE
    // listener can ever observe them. Without this, a listener has no idea which
    // transport it is on. It is the analogue of the BLE LINK_READY that the CCCD
    // subscribe callback produces for free.
    std::array<char, 256> snapshot{};
    const size_t len =
        eventBus::renderSnapshot(snapshot.data(), snapshot.size(), currentTransportKind());
    if (len > 0) {
        client->send(snapshot.data(), "status");
    }

    if (wantsLogs) {
        const bool wasIdle = !anyLogClients();
        for (auto& slot : s_logClients) {
            if (slot == nullptr) {
                slot = client;
                break;
            }
        }
        if (wasIdle && s_logStreamControl != nullptr) {
            // First log listener claims the shared ring. The analogue of the BLE
            // Log Control START opcode, which has no HTTP parity by contract.
            s_logStreamControl(true);
        }
    }
    LOG_INFO(TAG_HTTP, "SSE client attached (logs=%d, clients=%u)", wantsLogs ? 1 : 0,
             static_cast<unsigned int>(s_events.count()));
}

static void onEventClientDisconnect(AsyncEventSourceClient* client) {
    for (auto& slot : s_logClients) {
        if (slot == client) {
            slot = nullptr;
        }
    }
    // Released as soon as the last client that ASKED for logs is gone, whether
    // or not other listeners remain — which is the common case, since the app
    // keeps a status-only listener mounted.
    if (!anyLogClients() && s_logStreamControl != nullptr) {
        s_logStreamControl(false);
    }
}

namespace httpServer {

void sendStatusEvent(const char* json, size_t len) {
    if (!serverRunning || json == nullptr || len == 0 || s_events.count() == 0) {
        return;
    }
    (void)s_events.send(json, "status");
}

void start() {
    if (serverRunning) {
        LOG_WARNING(TAG_HTTP, "HTTP server already running");
        return;
    }

    if (!s_routesRegistered) {
        // CORS. The middleware replaces the sync server's enableCORS(true).
        static AsyncCorsMiddleware cors;
        cors.setOrigin("*");
        // DELETE is here for `DELETE /photos`: without it a browser client
        // fails the preflight and never sends the request at all.
        cors.setMethods("GET, POST, PUT, DELETE, OPTIONS");
        cors.setHeaders("Content-Type, If-None-Match");
        cors.setMaxAge(600);
        s_server.addMiddleware(&cors);
        // FIXES A PRE-EXISTING BUG, not one this feature introduced. A browser
        // cannot read a non-simple response header cross-origin without this, so
        // on Expo web X-Photo-Size has been INVISIBLE and the app's preview
        // substitution test ("is this header `preview`?") has always read `full`.
        // X-Photo-Taken-At joins it for the same reason (openapi requires it).
        DefaultHeaders::Instance().addHeader("Access-Control-Expose-Headers",
                                             "X-Photo-Size, X-Photo-Taken-At, ETag");

        s_server.on("/health", HTTP_GET, handleHealth);
        s_server.on("/status", HTTP_GET, handleStatus);
        s_server.on("/battery", HTTP_GET, handleBattery);
        s_server.on(
            "/upload", HTTP_POST, [](AsyncWebServerRequest* request) { (void)request; },
            handleUploadChunk, handleUploadBody);
        s_server.on("/bluetooth", HTTP_POST, handlePostBluetooth);
        s_server.on("/capture", HTTP_POST, handlePostCapture);
        s_server.on("/camera", HTTP_GET, handleGetCamera);
        static AsyncCallbackJsonWebHandler cameraPut("/camera", handlePutCamera);
        cameraPut.setMethod(HTTP_PUT);
        cameraPut.setMaxContentLength(512);
        s_server.addHandler(&cameraPut);
        s_server.on("/sleep", HTTP_POST, handlePostSleep);
        s_server.on("/clock", HTTP_GET, handleGetClock);
        s_server.on("/clock", HTTP_POST, handlePostClock);
        s_server.on(AsyncURIMatcher::prefix("/photos"), HTTP_GET, handleGetPhoto);
        s_server.on(AsyncURIMatcher::prefix("/photos"), HTTP_DELETE, handleDeletePhotos);
        s_server.on("/perftest", HTTP_GET, handleGetPerftest);

        // The filter records the ?logs= opt-in for the onConnect below, which
        // has no access to the request. Safe despite appearing racy: AsyncTCP
        // dispatches on a single task, so the filter and the client construction
        // it precedes run back to back with no other request interleaved.
        s_events.setFilter([](AsyncWebServerRequest* request) {
            s_pendingWantsLogs =
                request->hasParam("logs") && request->getParam("logs")->value() == "1";
            return true;
        });
        s_events.onConnect(onEventClientConnect);
        s_events.onDisconnect(onEventClientDisconnect);
        s_server.addHandler(&s_events);

        s_server.onNotFound(handleNotFound);
        s_routesRegistered = true;
    }

    s_uploadLoad.open();
    s_server.begin();
    serverRunning = true;
    s_lastHeartbeatMs = millis();
    eventBus::setSseSink(sendStatusEvent);
    eventBus::setStorageFreeProvider(storage::sdFreeBytesCached);
    LOG_INFO(TAG_HTTP, "HTTP server started on port 80");
}

// Resolve a paused request with an error and clear the slot. Called from stop()
// so a pause cannot outlive the server it was taken on.
static void resolvePaused(PendingRequest& slot, int code, const char* error) {
    if (!slot.active.exchange(false)) {
        return;
    }
    if (auto request = slot.request.lock()) {
        sendError(request.get(), code, error);
    }
    slot.request.reset();
}

void stop() {
    if (!serverRunning) {
        return;
    }
    s_uploadLoad.close();  // close admission/reservation before asynchronous teardown
    // A pause must never outlive the server. stop() runs mid-switch, from the
    // Wi-Fi surface teardown, from the BLE-central-gone path and pre-sleep.
    resolvePaused(s_pendingCapture, 503, "server stopping");
    resolvePaused(s_pendingPreview, 503, "server stopping");
    // Close the SSE sockets explicitly. This matters most on the switch path,
    // one line before the radio is dropped: a half-open stream leaves the app
    // hanging instead of reconnecting.
    s_logClients.fill(nullptr);
    if (s_logStreamControl != nullptr) {
        s_logStreamControl(false);
    }
    s_events.close();
    eventBus::setSseSink(nullptr);
    s_server.end();
    serverRunning = false;
    // An upload torn down with the server never reaches its final chunk, so
    // clear the flag here too — otherwise isUploading() latches true across a
    // restart and every later SWITCH is rejected as busy.
    s_uploadLoad.close();
    LOG_INFO(TAG_HTTP, "HTTP server stopped");
}

bool isRunning() { return serverRunning; }

void tick() {
    if (!serverRunning) {
        // A request paused on the AsyncTCP task can be armed just after stop()
        // resolved the slots. Clearing it here rather than only in stop() is
        // what keeps a stale slot from latching 409 CAPTURE_IN_PROGRESS on every
        // later request for the rest of the boot.
        s_pendingCapture.active.store(false);
        s_pendingCapture.request.reset();
        s_pendingPreview.active.store(false);
        s_pendingPreview.request.reset();
        s_pendingSdJob.active.store(false);
        s_pendingSdJob.request.reset();
        return;
    }

    // Sampling the SD free space belongs on this task, not in a handler — see
    // handleStatus. Below the early-out on purpose: with the server down there
    // is no /status handler and no listener to read it, so taking the card lock
    // and walking the FAT would contend with the capture path for nothing.
    storage::refreshSdFreeBytes();

    // The card-walking jobs. Both are bounded — one directory walk, at most
    // cfg::PHOTO_INDEX_PAGE_MAX / PHOTO_RELEASE_BATCH_MAX entries — and both run
    // HERE rather than in their handler, because taking the SD lock on the
    // AsyncTCP task stalls every other connection including the SSE keep-alive.
    if (s_pendingSdJob.active.load()) {
        const SdJobKind kind = s_pendingSdJob.kind;
        const uint32_t before = s_pendingSdJob.before;
        const uint32_t after = s_pendingSdJob.after;
        const uint32_t limit = s_pendingSdJob.limit;
        s_pendingSdJob.active.store(false);
        s_pendingSdJob.kind = SdJobKind::None;

        if (auto request = s_pendingSdJob.request.lock()) {
            if (kind == SdJobKind::ListPhotos) {
                std::array<uint32_t, cfg::PHOTO_INDEX_PAGE_MAX> ids{};
                std::array<uint32_t, cfg::PHOTO_INDEX_PAGE_MAX> sizes{};
                std::array<uint32_t, cfg::PHOTO_INDEX_PAGE_MAX> takenAt{};
                size_t count = 0;
                // The bounds go INTO the walk, not around it: filtering the
                // result here would take the newest page and then throw it
                // away, so a client paging backwards could never see past the
                // newest PHOTO_INDEX_PAGE_MAX photos. `limit` is already
                // clamped to the buffer by handleGetPhotoIndex; min() keeps
                // that true if the clamp ever changes.
                const size_t max = std::min(static_cast<size_t>(limit), ids.size());
                if (!photoStore::listIds(after, before, ids.data(), sizes.data(), takenAt.data(),
                                         max, count)) {
                    sendError(request.get(), 503, "storage unavailable");
                } else {
                    JsonDocument out;
                    // From the durable counter, NOT from what the walk found:
                    // releasing empties the card without rewinding the counter,
                    // and a listing-derived figure would make a release look
                    // exactly like a counter restart. They mean opposite things.
                    out["latest"] = photoStore::latestId();
                    JsonArray photos = out["photos"].to<JsonArray>();
                    for (size_t i = 0; i < count; ++i) {
                        JsonObject entry = photos.add<JsonObject>();
                        entry["id"] = ids[i];
                        entry["bytes"] = sizes[i];
                        // ABSENT, not 0, when undated (PhotoIndexEntry.taken_at).
                        if (clockCodec::validUtc(takenAt[i])) {
                            entry["taken_at"] = takenAt[i];
                        }
                    }
                    String body;
                    serializeJson(out, body);
                    request->send(200, "application/json", body);
                }
            } else if (kind == SdJobKind::ReleasePhotos) {
                uint32_t deleted = 0;
                uint64_t freed = 0;
                if (!photoStore::removeBelow(before, deleted, freed)) {
                    sendError(request.get(), 503, "storage unavailable");
                } else {
                    // A thumb must never outlive its photo — and here it would
                    // also occupy the very space the release was for.
                    previewStore::evictBelow(before);
                    JsonDocument out;
                    out["deleted"] = deleted;
                    out["freed"] = freed;
                    String body;
                    serializeJson(out, body);
                    request->send(200, "application/json", body);
                }
            }
        }
        s_pendingSdJob.request.reset();
    }

    if (s_pendingCapture.active.load()) {
        bool ok = false;
        uint32_t id = 0;
        uint32_t takenAt = 0;
        const bool finished =
            (s_captureResultProbe != nullptr) && s_captureResultProbe(ok, id, takenAt);
        const bool expired = static_cast<int32_t>(millis() - s_pendingCapture.deadlineMs) >= 0;
        if (finished || expired) {
            s_pendingCapture.active.store(false);
            if (auto request = s_pendingCapture.request.lock()) {
                if (finished && ok) {
                    JsonDocument out;
                    out["id"] = id;
                    // Same instant as the photo's EXIF, absent when undated.
                    if (clockCodec::validUtc(takenAt)) {
                        out["taken_at"] = takenAt;
                    }
                    String response;
                    serializeJson(out, response);
                    request->send(200, "application/json", response);
                } else {
                    // Same semantics as the old inline wait's timeout, minus the
                    // loopTask stall: a truthful 503 beats a stalled surface, and
                    // a blind retry gets an honest 409 from the in-flight gate.
                    sendError(request.get(), 503, "CAPTURE_FAILED");
                }
            }
            s_pendingCapture.request.reset();
        }
    }

    if (s_pendingPreview.active.load()) {
        const bool ready = !previewStore::isGenerating(s_pendingPreview.id);
        const bool expired = static_cast<int32_t>(millis() - s_pendingPreview.deadlineMs) >= 0;
        if (ready || expired) {
            const uint32_t id = s_pendingPreview.id;
            s_pendingPreview.active.store(false);
            if (auto request = s_pendingPreview.request.lock()) {
                servePhoto(request.get(), id, /*wantPreview=*/true);
            }
            s_pendingPreview.request.reset();
        }
    }

    // Heartbeat. Lets a listener tell a quiet device from a dead link, keeps TCP
    // intermediaries from timing the stream out, and is the one place besides the
    // connect snapshot that carries storage_free.
    if (s_events.count() > 0 &&
        static_cast<uint32_t>(millis() - s_lastHeartbeatMs) >= cfg::HTTP_SSE_HEARTBEAT_MS) {
        s_lastHeartbeatMs = millis();
        std::array<char, 256> beat{};
        const size_t len =
            eventBus::renderSnapshot(beat.data(), beat.size(), currentTransportKind());
        if (len > 0) {
            (void)s_events.send(beat.data(), "status");
        }
    }
}

void setActivityCallback(ActivityCallback callback) { s_activityCallback = callback; }

void setTransferPowerHook(TransferPowerHook hook) { s_transferPowerHook = hook; }

void setTransportKindProvider(TransportKindProvider provider) {
    s_transportKindProvider = provider;
}

void setTransportSwitchHandler(TransportSwitchHandler handler) {
    s_transportSwitchHandler = handler;
}

void setCaptureHandler(CaptureHandler handler) { s_captureHandler = handler; }

void setCaptureResultProbe(CaptureResultProbe probe) { s_captureResultProbe = probe; }

void setSleepHandler(SleepHandler handler) { s_sleepHandler = handler; }
void setBatteryProvider(BatteryProvider provider) { s_batteryProvider = provider; }
bool renderBattery(char* out, size_t capacity) {
    return battery::formatJson(s_batteryProvider ? s_batteryProvider() : battery::unsupported(),
                               out, capacity);
}

void setLogStreamControl(LogStreamControl control) { s_logStreamControl = control; }

bool isUploading() { return s_uploadLoad.active(); }

size_t renderClockState(bool known, uint32_t utc, int16_t utcOffset, char* out, size_t n) {
    if (out == nullptr || n == 0) {
        return 0;
    }
    int written = 0;
    if (known && clockCodec::validUtc(utc) && clockCodec::validOffset(utcOffset)) {
        written = snprintf(out, n, "{\"set\":true,\"utc\":%lu,\"utc_offset\":%d}",
                           static_cast<unsigned long>(utc), static_cast<int>(utcOffset));
    } else {
        written = snprintf(out, n, "{\"set\":false}");
    }
    if (written <= 0 || static_cast<size_t>(written) >= n) {
        out[0] = '\0';
        return 0;
    }
    return static_cast<size_t>(written);
}

bool parseClockQuery(const char* utc, const char* utcOffset, uint32_t& outUtc, int16_t& outOffset) {
    uint32_t u = 0;
    int16_t o = 0;
    if (!clockCodec::parseUtc(utc, u) || !clockCodec::parseOffset(utcOffset, o)) {
        return false;
    }
    outUtc = u;
    outOffset = o;
    return true;
}

bool formatTakenAtHeader(uint32_t takenAt, char* out, size_t n) {
    if (out == nullptr || !clockCodec::validUtc(takenAt)) {
        return false;
    }
    const int written = snprintf(out, n, "%lu", static_cast<unsigned long>(takenAt));
    return written > 0 && static_cast<size_t>(written) < n;
}

}  // namespace httpServer
