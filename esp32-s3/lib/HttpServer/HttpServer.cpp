#include "HttpServer.h"

#include <ArduinoJson.h>
#include <SD_MMC.h>
#include <WebServer.h>
#include <esp_task_wdt.h>
#include <uri/UriBraces.h>

#include <algorithm>
#include <array>

#include "CameraHandler.h"
#include "CameraSettingsCodec.h"
#include "Config.h"
#include "DeepSleep.h"
#include "Logger.h"
#include "PhotoStore.h"
#include "PreviewStore.h"
#include "Storage.h"
#include "WifiManager.h"

static WebServer* pServer = nullptr;
static bool serverRunning = false;
// True from UPLOAD_FILE_START to UPLOAD_FILE_END / UPLOAD_FILE_ABORTED. This
// is bookkeeping ONLY — it is deliberately no longer tied to holding the SD
// mutex, see handleUpload.
static bool s_uploadInFlight = false;
static httpServer::ActivityCallback s_activityCallback = nullptr;
static httpServer::TransferPowerHook s_transferPowerHook = nullptr;
static httpServer::TransportKindProvider s_transportKindProvider = nullptr;
static httpServer::TransportSwitchHandler s_transportSwitchHandler = nullptr;
static httpServer::CaptureHandler s_captureHandler = nullptr;
static httpServer::SleepHandler s_sleepHandler = nullptr;

// Shared bulk-TX buffer for GET /photos/{id} and GET /perftest. Static, not
// stack: 16 KB would be a loopTask stack-smash risk, and the sync WebServer
// serves one connection at a time so a single .bss buffer is race-free.
// Sized by SD batching, not TCP: lwIP's baked-in default SND_BUF (~5.7 KB —
// sdkconfig of the prebuilt arduino-esp32 libs, not overridable from
// build_flags) makes client.write() drain any larger chunk
// segment-by-segment anyway.
static std::array<uint8_t, cfg::HTTP_PHOTO_TX_CHUNK_SIZE> s_txChunk;

static void noteActivity() {
    if (s_activityCallback != nullptr) {
        s_activityCallback();
    }
}

static const char* currentTransportKind() {
    return (s_transportKindProvider != nullptr) ? s_transportKindProvider()
                                                : wifiManager::transportKind();
}

static void sendError(int code, const char* error) {
    JsonDocument doc;
    doc["error"] = error;
    String body;
    serializeJson(doc, body);
    pServer->send(code, "application/json", body);
}

void handleHealth() {
    noteActivity();
    pServer->send(200, "application/json", "{\"status\":\"ok\"}");
}

void handleStatus() {
    noteActivity();
    JsonDocument doc;
    doc["mode"] = wifiManager::getMode() == wifiManager::WifiMode::STA       ? "STA"
                  : wifiManager::getMode() == wifiManager::WifiMode::HOTSPOT ? "HOTSPOT"
                                                                            : "IDLE";
    doc["current_transport"] = currentTransportKind();
    doc["ip"] = wifiManager::getIPAddress();
    doc["ssid"] = wifiManager::getSSID();
    doc["rssi"] = wifiManager::getRSSI();
    {
        storage::SdLock guard;
        // `storage_free` is best-effort: if the card is busy elsewhere, report
        // 0 rather than block the status response behind another task's I/O.
        doc["storage_free"] = guard.held() ? (SD_MMC.totalBytes() - SD_MMC.usedBytes()) : 0;
    }

    String response;
    serializeJson(doc, response);
    pServer->send(200, "application/json", response);
}

// POST /upload spans many handler invocations (START → WRITE* → END/ABORTED),
// and the framework blocks on the socket BETWEEN them — `_uploadReadByte`
// spins `while (!client.available() && client.connected()) delay(2)`, which
// never terminates on a half-open socket. Holding the SD mutex across that
// whole span (as this handler used to) parks the Core-1 capture task, the
// logger flush and every other SD consumer on network latency controlled by
// the client, and `waitForCaptureIdle()` then burns its budget and deep-sleeps
// mid-write — the exact torn-file case it exists to prevent.
//
// So the lock is taken per PHASE instead: each invocation is bounded work on
// the card, and the open `File` handle is perfectly safe to carry across
// phases unlocked as long as every operation on it is serialised. `isUploading()`
// is backed by its own flag rather than by lock ownership.
void handleUpload() {
    noteActivity();
    HTTPUpload& upload = pServer->upload();
    static File uploadFile;
    static String uploadPath;
    static bool uploadFailed;

    if (upload.status == UPLOAD_FILE_START) {
        uploadFailed = false;
        uploadPath = "";
        s_uploadInFlight = true;

        storage::SdLock guard;
        if (!guard.held()) {
            uploadFailed = true;
            LOG_ERROR(TAG_HTTP, "Upload: SD bus busy, refusing upload");
            return;
        }

        // Create the upload directory if missing — SD_MMC.open(FILE_WRITE) does not
        // create parent directories, so a write to a non-existent dir silently fails.
        if (!storage::ensureDir(cfg::UPLOAD_DIR)) {
            uploadFailed = true;
            LOG_ERROR(TAG_HTTP, "Upload: cannot create %s", cfg::UPLOAD_DIR);
            return;
        }

        uint64_t freeSpace = SD_MMC.totalBytes() - SD_MMC.usedBytes();
        // The ESP32 Arduino Core's HTTPUpload struct no longer exposes a declared
        // `contentLength`; `totalSize` accumulates across chunks and is 0 at
        // UPLOAD_FILE_START, so fall back to the chunk size as the minimum
        // free-space requirement (was `upload.contentLength`).
        uint64_t requiredSpace = upload.totalSize > 0 ? upload.totalSize : cfg::HTTP_CHUNK_SIZE;
        if (freeSpace < requiredSpace) {
            uploadFailed = true;
            LOG_ERROR(TAG_HTTP, "Upload: insufficient storage (%llu bytes free, %llu needed)",
                      static_cast<unsigned long long>(freeSpace),
                      static_cast<unsigned long long>(requiredSpace));
            return;
        }

        uploadPath = String(cfg::UPLOAD_DIR) + "/" + String(millis()) + "_" + upload.filename;
        uploadFile = SD_MMC.open(uploadPath, FILE_WRITE);
        if (!uploadFile) {
            uploadFailed = true;
            LOG_ERROR(TAG_HTTP, "Upload: cannot open %s for writing", uploadPath.c_str());
            return;
        }
        LOG_INFO(TAG_HTTP, "Upload started: %s", uploadPath.c_str());
    } else if (upload.status == UPLOAD_FILE_WRITE) {
        if (uploadFile && !uploadFailed) {
            storage::SdLock guard;
            if (!guard.held()) {
                uploadFailed = true;
                LOG_ERROR(TAG_HTTP, "Upload: SD bus busy mid-stream, aborting");
                return;
            }
            size_t written = uploadFile.write(upload.buf, upload.currentSize);
            if (written < upload.currentSize) {
                // Short write means the card filled up mid-stream.
                uploadFailed = true;
                LOG_ERROR(TAG_HTTP, "Upload: short write (%zu/%zu) — storage full", written,
                          upload.currentSize);
            }
        }
    } else if (upload.status == UPLOAD_FILE_END) {
        const String finishedPath = uploadPath;
        {
            storage::SdLock guard;
            if (uploadFile) {
                uploadFile.close();
            }
            if (uploadFailed && uploadPath.length() > 0 && SD_MMC.exists(uploadPath)) {
                SD_MMC.remove(uploadPath);
            }
        }
        // Retire the path BEFORE responding. The framework re-enters this
        // handler with UPLOAD_FILE_ABORTED right after a successful END when
        // the client has already disconnected (WebServer Parsing.cpp: END is
        // dispatched, then `if (!client.connected()) _parseFormUploadAborted()`),
        // and an ABORTED branch that deletes unconditionally would erase the
        // very file this response reports as stored. Clearing the path — plus
        // the uploadFailed guard below — makes that re-entry a no-op.
        uploadPath = "";
        s_uploadInFlight = false;
        if (uploadFailed) {
            sendError(507, "storage full");
            return;
        }

        JsonDocument doc;
        doc["filename"] = finishedPath;
        doc["size"] = upload.totalSize;
        String response;
        serializeJson(doc, response);
        pServer->send(200, "application/json", response);
        LOG_INFO(TAG_HTTP, "Upload complete: %s (%zu bytes)", finishedPath.c_str(),
                 upload.totalSize);
    } else if (upload.status == UPLOAD_FILE_ABORTED) {
        storage::SdLock guard;
        if (uploadFile) {
            uploadFile.close();
        }
        // A non-empty `uploadPath` here means the transfer never reached END,
        // so what is on the card is a partial file and must go. After a
        // completed END the path is empty and this is the post-END re-entry
        // for a disconnected client — nothing to clean up, and crucially
        // nothing to delete.
        if (uploadPath.length() > 0) {
            if (SD_MMC.exists(uploadPath)) {
                SD_MMC.remove(uploadPath);
            }
            LOG_WARNING(TAG_HTTP, "Upload aborted — removed partial %s", uploadPath.c_str());
        }
        uploadPath = "";
        s_uploadInFlight = false;
    }
}

void handleGetPhotoNoId() {
    noteActivity();
    pServer->send(400, "application/json", "{\"error\":\"invalid photo id\"}");
}

// Stream a pinned preview straight out of PSRAM. Same chunked write loop and
// same watchdog/deadline contract as the full path, but with NO SdLock and no
// File handle — which is exactly what lets a cached preview be served while a
// USB host owns the card.
static void sendPreview(uint32_t id, const previewStore::Handle& preview) {
    // Headers BEFORE the If-None-Match branch, deliberately: WebServer emits
    // queued headers on whichever send() runs, so putting X-Photo-Size below
    // the branch would strip it from every 304 — and a client whose entire
    // substitution test is "is this header `preview`?" would then misread every
    // revalidation as a fallback to the full photo.
    std::array<char, 40> etag{};
    snprintf(etag.data(), etag.size(), "\"p%u-p-%u\"", static_cast<unsigned int>(id),
             static_cast<unsigned int>(preview.len));
    pServer->sendHeader("ETag", etag.data());
    pServer->sendHeader("Cache-Control", cfg::HTTP_PREVIEW_CACHE_CONTROL);
    pServer->sendHeader(cfg::HTTP_HEADER_PHOTO_SIZE, cfg::HTTP_PHOTO_SIZE_PREVIEW);
    if (pServer->header("If-None-Match") == etag.data()) {
        pServer->send(304, cfg::HTTP_CONTENT_TYPE_JPEG, "");
        return;
    }

    pServer->setContentLength(preview.len);
    pServer->send(200, cfg::HTTP_CONTENT_TYPE_JPEG, "");

    WiFiClient client = pServer->client();
    client.setNoDelay(true);
    const uint32_t txStartMs = millis();
    size_t sent = 0;
    while (sent < preview.len && client.connected()) {
        esp_task_wdt_reset();
        if (millis() - txStartMs > cfg::HTTP_TRANSFER_DEADLINE_MS) {
            LOG_WARNING(TAG_HTTP, "Preview %u transfer deadline — dropping wedged client",
                        static_cast<unsigned int>(id));
            break;
        }
        const size_t remaining = preview.len - sent;
        const size_t toWrite = std::min(remaining, cfg::HTTP_PHOTO_TX_CHUNK_SIZE);
        const size_t written = client.write(preview.data + sent, toWrite);
        if (written == 0) {
            break;  // peer gone
        }
        sent += written;
    }
    const uint32_t elapsedMs = millis() - txStartMs;
    LOG_INFO(TAG_HTTP, "Preview %u sent: %zu/%zu bytes in %lu ms (RSSI %d dBm, heap %u)",
             static_cast<unsigned int>(id), sent, preview.len,
             static_cast<unsigned long>(elapsedMs), static_cast<int>(WiFi.RSSI()),
             static_cast<unsigned int>(ESP.getFreeHeap()));
}

void handleGetPhoto() {
    noteActivity();
    if (s_transferPowerHook != nullptr) {
        s_transferPowerHook();
    }
    const String raw = pServer->pathArg(0);
    uint32_t id = 0;
    if (!photoStore::parseId(raw.c_str(), id)) {
        pServer->send(400, "application/json", "{\"error\":\"invalid photo id\"}");
        return;
    }

    // Level of detail. An unrecognised value is treated as `full`: an invalid
    // enum is a client bug, and answering 400 would create exactly the "error
    // that only exists because of this feature" the contract forbids. An absent
    // parameter takes the existing path with zero behavioural change.
    const String sizeArg = pServer->arg(cfg::HTTP_ARG_PHOTO_SIZE);
    const bool wantPreview = sizeArg == cfg::HTTP_PHOTO_SIZE_PREVIEW;
    if (!wantPreview && sizeArg.length() > 0 && sizeArg != cfg::HTTP_PHOTO_SIZE_FULL) {
        LOG_WARNING(TAG_HTTP, "Unknown size '%s' — serving full", sizeArg.c_str());
    }

    // The preview tiers run BEFORE the mount check on purpose: tier 1 is pure
    // RAM, so a cached preview is served correctly while USB MSC owns the card
    // and storage::isSuspended() is true. A miss falls through to the full path
    // and produces today's 503/404, unchanged.
    if (wantPreview) {
        // TIER 0 — the app requests the preview ~30 ms after the capture
        // response, so the common case is hit-in-progress. This bounded wait is
        // what buys the sub-second picture. Reachable only while a generation
        // for THIS id is in flight, so at most one request can ever be waiting.
        if (previewStore::isGenerating(id)) {
            (void)previewStore::waitFor(id, cfg::HTTP_PREVIEW_WAIT_TIMEOUT_MS);
        }
        // TIER 1 — PSRAM LRU. TIER 2 — the thumb on the card, promoted into the
        // LRU so the next open is a tier-1 hit.
        previewStore::Handle preview = previewStore::acquire(id);
        if (!preview.valid) {
            preview = previewStore::acquireFromStorage(id);
        }
        if (preview.valid) {
            sendPreview(id, preview);
            previewStore::release(preview);
            return;
        }
        // TIER 3 — no preview anywhere. Never an error: fall through to full.
        LOG_INFO(TAG_HTTP, "Preview %u miss — serving full", static_cast<unsigned int>(id));
    }

    if (!storage::ensureMounted()) {
        pServer->send(503, "application/json", "{\"error\":\"storage unavailable\"}");
        return;
    }

    std::array<char, cfg::FILENAME_BUF_SIZE> path{};
    deepsleep::generateFilename(path.data(), path.size(), static_cast<int32_t>(id));

    File file;
    size_t expected = 0;
    {
        storage::SdLock guard;
        if (!guard.held()) {
            sendError(503, "storage busy");
            return;
        }
        if (!SD_MMC.exists(path.data())) {
            sendError(404, "photo not found");
            return;
        }
        file = SD_MMC.open(path.data(), FILE_READ);
        if (!file) {
            sendError(503, "storage unavailable");
            return;
        }
        expected = file.size();
    }

    // A photo id's file is written exactly once per capture, so id+size is a
    // stable validator. `Cache-Control: no-cache` forces revalidation on
    // every use (a saturated-id overwrite is still caught) while letting a
    // remount of an unchanged photo cost a ~100-byte 304 instead of another
    // full stream through this single-connection server.
    std::array<char, 40> etag{};
    snprintf(etag.data(), etag.size(), "\"p%u-%u\"", static_cast<unsigned int>(id),
             static_cast<unsigned int>(expected));
    pServer->sendHeader("ETag", etag.data());
    pServer->sendHeader("Cache-Control", "no-cache");
    // Above the If-None-Match branch so it rides the 304 too — see sendPreview.
    // On this path the value is always `full`, which is how a client that ASKED
    // for a preview detects the substitution.
    pServer->sendHeader(cfg::HTTP_HEADER_PHOTO_SIZE, cfg::HTTP_PHOTO_SIZE_FULL);
    if (pServer->header("If-None-Match") == etag.data()) {
        {
            storage::SdLock guard;
            file.close();
        }
        pServer->send(304, cfg::HTTP_CONTENT_TYPE_JPEG, "");
        return;
    }

    // Stream the JPEG WITHOUT holding the SD lock across the socket writes.
    // `pServer->streamFile()` would push the whole file to a client that can
    // stall at any point, so a slow or half-open TCP connection would park the
    // Core-1 capture task and the logger flush on the card for as long as the
    // client cared to take. Instead the lock is re-taken per chunk: only the
    // SD reads are serialised, and network back-pressure stays off the bus.
    pServer->setContentLength(expected);
    pServer->send(200, cfg::HTTP_CONTENT_TYPE_JPEG, "");

    WiFiClient client = pServer->client();
    // Nagle would sit on the sub-MSS tail segment of every chunk waiting for
    // an ACK; a one-way bulk transfer has nothing to coalesce it with.
    client.setNoDelay(true);
    const uint32_t txStartMs = millis();
    size_t sent = 0;
    while (sent < expected && client.connected()) {
        // This loop runs on loopTask, whose 30 s task watchdog is armed: a
        // slow or wedged client used to starve it past the budget and ABORT
        // the whole device mid-transfer (hardware-observed). Feed it per
        // chunk — the client write below is the only long pole.
        esp_task_wdt_reset();
        if (millis() - txStartMs > cfg::HTTP_TRANSFER_DEADLINE_MS) {
            LOG_WARNING(TAG_HTTP, "Photo %u transfer deadline (%lu ms) — dropping wedged client",
                        static_cast<unsigned int>(id),
                        static_cast<unsigned long>(cfg::HTTP_TRANSFER_DEADLINE_MS));
            break;
        }
        int read = 0;
        {
            storage::SdLock guard;
            if (!guard.held()) {
                LOG_WARNING(TAG_HTTP, "Photo %u send aborted — SD bus busy",
                            static_cast<unsigned int>(id));
                break;
            }
            read = file.read(s_txChunk.data(), s_txChunk.size());
        }
        if (read <= 0) {
            break;
        }
        const size_t written = client.write(s_txChunk.data(), static_cast<size_t>(read));
        if (written == 0) {
            break;  // peer gone
        }
        sent += written;
    }
    {
        storage::SdLock guard;
        file.close();
    }
    // RSSI + heap on the outcome lines: a degraded transfer then shows on
    // serial whether the RF sagged or the device is under memory pressure —
    // without either, the slowness is the far side of the link.
    if (sent != expected) {
        LOG_WARNING(TAG_HTTP, "Photo %u short send (%zu/%zu, RSSI %d dBm, heap %u)",
                    static_cast<unsigned int>(id), sent, expected, static_cast<int>(WiFi.RSSI()),
                    static_cast<unsigned int>(ESP.getFreeHeap()));
    } else {
        const uint32_t elapsedMs = millis() - txStartMs;
        LOG_INFO(TAG_HTTP, "Photo %u sent: %zu bytes in %lu ms = %lu kbit/s (RSSI %d dBm, heap %u)",
                 static_cast<unsigned int>(id), sent, static_cast<unsigned long>(elapsedMs),
                 static_cast<unsigned long>(elapsedMs > 0 ? (sent * 8UL) / elapsedMs : 0),
                 static_cast<int>(WiFi.RSSI()), static_cast<unsigned int>(ESP.getFreeHeap()));
    }
}

// GET /perftest?bytes=N — CONTRACT-FREE diagnostic (deliberately not in
// contracts/http/openapi.yaml; same rationale as the serial bench tokens in
// src/main.cpp): streams a generated pattern straight from RAM, no SD
// involved. Comparing it against GET /photos/<id> splits "the radio/TCP is
// slow" from "the SD path is slow" in one bench session.
void handleGetPerftest() {
    noteActivity();
    if (s_transferPowerHook != nullptr) {
        s_transferPowerHook();
    }
    constexpr size_t kMinBytes = 64 * 1024;
    constexpr size_t kMaxBytes = 4 * 1024 * 1024;
    constexpr size_t kDefaultBytes = 256 * 1024;
    size_t total = kDefaultBytes;
    if (pServer->hasArg("bytes")) {
        const long requested = pServer->arg("bytes").toInt();
        if (requested > 0) {
            total = static_cast<size_t>(requested);
        }
    }
    total = std::min(kMaxBytes, std::max(kMinBytes, total));

    for (size_t i = 0; i < s_txChunk.size(); ++i) {
        s_txChunk[i] = static_cast<uint8_t>(i);
    }
    pServer->setContentLength(total);
    pServer->send(200, "application/octet-stream", "");

    WiFiClient client = pServer->client();
    client.setNoDelay(true);
    const uint32_t txStartMs = millis();
    size_t sent = 0;
    while (sent < total && client.connected()) {
        esp_task_wdt_reset();  // same loopTask-watchdog contract as handleGetPhoto
        if (millis() - txStartMs > cfg::HTTP_TRANSFER_DEADLINE_MS) {
            LOG_WARNING(TAG_HTTP, "perftest transfer deadline (%lu ms) — dropping wedged client",
                        static_cast<unsigned long>(cfg::HTTP_TRANSFER_DEADLINE_MS));
            break;
        }
        const size_t remaining = total - sent;
        const size_t toWrite = std::min(remaining, s_txChunk.size());
        const size_t written = client.write(s_txChunk.data(), toWrite);
        if (written == 0) {
            break;  // peer gone
        }
        sent += written;
    }
    const uint32_t elapsedMs = millis() - txStartMs;
    LOG_INFO(TAG_HTTP, "perftest: %zu/%zu bytes in %lu ms = %lu kbit/s (RSSI %d dBm, heap %u)",
             sent, total, static_cast<unsigned long>(elapsedMs),
             static_cast<unsigned long>(elapsedMs > 0 ? (sent * 8UL) / elapsedMs : 0),
             static_cast<int>(WiFi.RSSI()), static_cast<unsigned int>(ESP.getFreeHeap()));
}

// POST /bluetooth — HTTP parity for the BLE SWITCH:ble opcode
// (contracts/http/openapi.yaml `/bluetooth`, the BLE counterpart of the
// `/wifi/*` routes). Bodiless ON PURPOSE: a POST without a Content-Type is a
// CORS-simple request, so the browser UI (Expo web) sends it straight away
// instead of preflighting with OPTIONS first — the old `/transport` JSON body
// forced a preflight this server answered 404, and the web switch never
// happened. Delegates every policy decision to the injected handler, which
// owns the transport state machine; this function only maps the outcome onto
// the pinned status codes.
void handlePostBluetooth() {
    noteActivity();
    if (s_transportSwitchHandler == nullptr) {
        sendError(503, "transport switching unavailable");
        return;
    }

    static const String kKind("ble");
    const httpServer::TransportSwitchOutcome outcome = s_transportSwitchHandler(kKind);
    switch (outcome) {
        case httpServer::TransportSwitchOutcome::UnknownKind:
            sendError(400, "unknown transport");
            return;
        case httpServer::TransportSwitchOutcome::SwitchInProgress:
            sendError(409, "SWITCH_IN_PROGRESS");
            return;
        case httpServer::TransportSwitchOutcome::CaptureInProgress:
            sendError(409, "CAPTURE_IN_PROGRESS");
            return;
        case httpServer::TransportSwitchOutcome::UploadInProgress:
            sendError(409, "UPLOAD_IN_PROGRESS");
            return;
        case httpServer::TransportSwitchOutcome::Failed:
            sendError(503, "SWITCH_FAILED");
            return;
        case httpServer::TransportSwitchOutcome::Switching:
        case httpServer::TransportSwitchOutcome::AlreadyActive: {
            JsonDocument out;
            out["transport"] = kKind;
            out["state"] =
                (outcome == httpServer::TransportSwitchOutcome::Switching) ? "switching" : "active";
            String response;
            serializeJson(out, response);
            pServer->send(200, "application/json", response);
            return;
        }
    }
}

// POST /capture — HTTP parity for the BLE CAPTURE opcode, so a phone on the
// Wi-Fi link (no BLE link, by construction) can still take a photo. Every
// policy decision belongs to the injected handler; this only maps the outcome
// onto status codes, exactly like handlePostBluetooth.
void handlePostCapture() {
    noteActivity();
    if (s_captureHandler == nullptr) {
        sendError(503, "capture unavailable");
        return;
    }
    uint32_t id = 0;
    switch (s_captureHandler(id)) {
        case httpServer::CaptureOutcome::Ok: {
            JsonDocument out;
            out["id"] = id;
            String response;
            serializeJson(out, response);
            pServer->send(200, "application/json", response);
            return;
        }
        case httpServer::CaptureOutcome::InFlight:
            sendError(409, "CAPTURE_IN_PROGRESS");
            return;
        case httpServer::CaptureOutcome::Failed:
        default:
            sendError(503, "CAPTURE_FAILED");
            return;
    }
}

// POST /sleep — HTTP parity for the BLE SLEEP opcode
// (contracts/http/openapi.yaml `/sleep`). The endpoint has been in the contract
// since the transport-parity work; this is the handler it never had.
//
// RESPOND FIRST, SLEEP LATER. The injected backend only records the request;
// `loop()` runs the actual sequence on its next tick. Two reasons this ordering
// is not optional: `esp_deep_sleep_start()` never returns, so anything after it
// is dead code; and tearing the radios down from inside `handleClient()` would
// free the stack that owns this very connection. The app needs the 200 to tell
// "accepted" from "the device fell over", and the socket closing right after is
// the expected teardown, not a fault.
// Serialise the settings in force. Shared by GET and by a successful PUT: the
// contract says a write echoes what is NOW in force, because the device may
// clamp a value whose wire range is wider than the fitted sensor supports.
void sendCameraSettings() {
    const camera::Settings s = camera::settings();
    const char* freq = cameraCodec::lightFrequency(s.lightFrequency);
    const char* low = cameraCodec::lowLight(s.lowLight);
    const char* orient = cameraCodec::orientation(s.orientation);
    if (freq == nullptr || low == nullptr || orient == nullptr) {
        sendError(503, "CAMERA_UNAVAILABLE");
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
    pServer->send(200, "application/json", response);
}

// GET /camera — the settings now in force, plus read-only facts for display.
void handleGetCamera() {
    noteActivity();
    sendCameraSettings();
}

// PUT /camera — apply a partial update.
//
// Reads the CURRENT settings and overlays only the fields present in the body,
// which is what makes omitted fields "leave unchanged" without the client
// having to read-modify-write. Validation is all-or-nothing: the overlay is
// built on a copy, so a bad field in a multi-field body leaves the device
// exactly as it was.
void handlePutCamera() {
    noteActivity();

    JsonDocument body;
    if (deserializeJson(body, pServer->arg("plain")) != DeserializationError::Ok) {
        sendError(400, "INVALID_JSON");
        return;
    }
    if (!body.is<JsonObject>()) {
        sendError(400, "INVALID_JSON");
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
                sendError(400, "INVALID_VALUE");
                return;
            }
            snprintf(token, sizeof(token), "%s", v);
        } else {
            sendError(400, "INVALID_VALUE");
            return;
        }
        if (!cameraCodec::applyKeyValue(next, key, token)) {
            sendError(400, "INVALID_VALUE");
            return;
        }
    }

    if (!camera::applySettings(next)) {
        sendError(400, "INVALID_VALUE");
        return;
    }
    sendCameraSettings();
}

void handlePostSleep() {
    noteActivity();
    if (s_sleepHandler == nullptr) {
        sendError(500, "sleep unavailable");
        return;
    }
    if (s_sleepHandler() == httpServer::SleepOutcome::Refused) {
        sendError(500, "SLEEP_REFUSED");
        return;
    }
    pServer->send(200, "application/json", "{\"status\":\"sleeping\"}");
}

void handleNotFound() {
    noteActivity();
    // CORS preflight. enableCORS(true) only decorates responses with the
    // Access-Control-Allow-* headers; it answers no OPTIONS by itself, and the
    // strict method matching of WebServer would land every preflight here as a
    // 404 — which a browser treats as "request forbidden". Answer 204 for any
    // path so a future JSON body on a route the web app calls keeps working.
    if (pServer->method() == HTTP_OPTIONS) {
        pServer->sendHeader("Access-Control-Max-Age", "600");
        pServer->send(204);
        return;
    }
    pServer->send(404, "application/json", "{\"error\":\"not found\"}");
}

namespace httpServer {

void start() {
    if (pServer) {
        LOG_WARNING(TAG_HTTP, "HTTP server already running");
        return;
    }

    pServer = new WebServer(80);
    // Browser UI (Expo web) fetches http://<device-ip>/health after WIFI_READY.
    // Without CORS the response is opaque and fetchHealth returns false → the
    // app auto-rescans while the device is already associated (solid green).
    // This only adds the Access-Control-Allow-* headers; the preflight answer
    // itself lives in handleNotFound (OPTIONS → 204).
    pServer->enableCORS(true);
    // WebServer discards request headers it was not told to keep; the photo
    // conditional-GET path (If-None-Match → 304) needs this one.
    static const char* kCollectedHeaders[] = {"If-None-Match"};
    pServer->collectHeaders(kCollectedHeaders, 1);

    pServer->on("/health", HTTP_GET, handleHealth);
    pServer->on("/status", HTTP_GET, handleStatus);
    pServer->on("/upload", HTTP_POST, []() {}, handleUpload);
    pServer->on("/bluetooth", HTTP_POST, handlePostBluetooth);
    pServer->on("/capture", HTTP_POST, handlePostCapture);
    pServer->on("/camera", HTTP_GET, handleGetCamera);
    pServer->on("/camera", HTTP_PUT, handlePutCamera);
    pServer->on("/sleep", HTTP_POST, handlePostSleep);
    pServer->on(UriBraces("/photos/{}"), HTTP_GET, handleGetPhoto);
    // Contract-free RAM-source throughput diagnostic — see handleGetPerftest.
    pServer->on("/perftest", HTTP_GET, handleGetPerftest);
    // "/photos/" needs no route of its own — UriBraces("/photos/{}") already
    // matches it with an empty arg, which parseId rejects.
    pServer->on("/photos", HTTP_GET, handleGetPhotoNoId);
    pServer->onNotFound(handleNotFound);

    pServer->begin();
    serverRunning = true;
    LOG_INFO(TAG_HTTP, "HTTP server started on port 80");
}

void stop() {
    if (pServer) {
        pServer->stop();
        delete pServer;
        pServer = nullptr;
        serverRunning = false;
        // An upload torn down with the server never reaches END/ABORTED, so
        // clear the flag here too — otherwise isUploading() latches true
        // across a restart and every later SWITCH is rejected as busy.
        s_uploadInFlight = false;
        LOG_INFO(TAG_HTTP, "HTTP server stopped");
    }
}

bool isRunning() { return serverRunning; }

void handleClient() {
    if (pServer && serverRunning) {
        pServer->handleClient();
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

void setSleepHandler(SleepHandler handler) { s_sleepHandler = handler; }

bool isUploading() {
    // Set on UPLOAD_FILE_START, cleared on UPLOAD_FILE_END / UPLOAD_FILE_ABORTED
    // and on stop() — see handleUpload.
    return s_uploadInFlight;
}

}  // namespace httpServer
