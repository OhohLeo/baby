#include "HttpServer.h"
#include "Config.h"
#include "DeepSleep.h"
#include "Logger.h"
#include "PhotoStore.h"
#include "Storage.h"
#include "WifiManager.h"

#include <WebServer.h>
#include <SD_MMC.h>
#include <ArduinoJson.h>
#include <uri/UriBraces.h>
#include <array>

// Defined in src/main.cpp (esp32_spec §4.1). Reports the active transport
// including the `ble` kind — `wifiManager::transportKind()` only emits
// `wifi_*|idle` and cannot.
extern const char* activeTransportKind();

static WebServer* pServer = nullptr;
static bool serverRunning = false;
// Held across multi-chunk POST /upload so capture/logger cannot touch SD_MMC
// while an upload File is open. Acquired in UPLOAD_FILE_START, released only
// in UPLOAD_FILE_END / UPLOAD_FILE_ABORTED (a leak here would starve Core-1
// capture forever).
static bool s_uploadSdLocked = false;
static httpServer::ActivityCallback s_activityCallback = nullptr;

static void noteActivity() {
    if (s_activityCallback != nullptr) {
        s_activityCallback();
    }
}

static void releaseUploadSdLock() {
    if (s_uploadSdLocked) {
        storage::unlockSd();
        s_uploadSdLocked = false;
    }
}

void handleHealth() {
    noteActivity();
    pServer->send(200, "application/json", "{\"status\":\"ok\"}");
}

void handleStatus() {
    noteActivity();
    JsonDocument doc;
    doc["mode"] = wifiManager::getMode() == wifiManager::WifiMode::STA ? "STA" :
                  wifiManager::getMode() == wifiManager::WifiMode::AP ? "AP" :
                  wifiManager::getMode() == wifiManager::WifiMode::HOTSPOT ? "HOTSPOT" : "IDLE";
    doc["current_transport"] = activeTransportKind();
    doc["provisioning_strategy"] = wifiManager::provisioningStrategyString();
    doc["ip"] = wifiManager::getIPAddress();
    doc["ssid"] = wifiManager::getSSID();
    doc["rssi"] = wifiManager::getRSSI();
    {
        storage::SdLock guard;
        doc["storage_free"] = SD_MMC.totalBytes() - SD_MMC.usedBytes();
    }
    
    String response;
    serializeJson(doc, response);
    pServer->send(200, "application/json", response);
}

void handlePutPrefs() {
    noteActivity();
    if (!pServer->hasArg("plain")) {
        pServer->send(400, "application/json", "{\"error\":\"missing body\"}");
        return;
    }
    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, pServer->arg("plain"));
    if (err) {
        pServer->send(400, "application/json", "{\"error\":\"invalid json\"}");
        return;
    }
    const char* strategy = doc["provisioning_strategy"] | "";
    if (!wifiManager::setProvisioningStrategy(String(strategy))) {
        pServer->send(400, "application/json", "{\"error\":\"unknown provisioning_strategy\"}");
        return;
    }
    JsonDocument out;
    out["provisioning_strategy"] = wifiManager::provisioningStrategyString();
    String response;
    serializeJson(out, response);
    pServer->send(200, "application/json", response);
}

void handleUpload() {
    noteActivity();
    HTTPUpload& upload = pServer->upload();
    static File uploadFile;
    static String uploadPath;
    static bool uploadFailed;

    if (upload.status == UPLOAD_FILE_START) {
        uploadFailed = false;
        uploadPath = "";

        // Lock once for the whole multi-chunk upload — released only in the
        // END/ABORTED phases below, even when this START phase fails, so the
        // failure cleanup there still runs under the lock.
        if (!s_uploadSdLocked) {
            storage::lockSd();
            s_uploadSdLocked = true;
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
            size_t written = uploadFile.write(upload.buf, upload.currentSize);
            if (written < upload.currentSize) {
                // Short write means the card filled up mid-stream.
                uploadFailed = true;
                LOG_ERROR(TAG_HTTP, "Upload: short write (%zu/%zu) — storage full",
                          written, upload.currentSize);
            }
        }
    } else if (upload.status == UPLOAD_FILE_END) {
        if (uploadFile) {
            uploadFile.close();
        }
        if (uploadFailed && uploadPath.length() > 0 && SD_MMC.exists(uploadPath)) {
            SD_MMC.remove(uploadPath);
        }
        releaseUploadSdLock();
        if (uploadFailed) {
            pServer->send(507, "application/json", "{\"error\":\"storage full\"}");
            return;
        }

        JsonDocument doc;
        doc["filename"] = uploadPath;
        doc["size"] = upload.totalSize;
        String response;
        serializeJson(doc, response);
        pServer->send(200, "application/json", response);
        LOG_INFO(TAG_HTTP, "Upload complete: %s (%zu bytes)", uploadPath.c_str(), upload.totalSize);
    } else if (upload.status == UPLOAD_FILE_ABORTED) {
        if (uploadFile) {
            uploadFile.close();
        }
        if (uploadPath.length() > 0 && SD_MMC.exists(uploadPath)) {
            SD_MMC.remove(uploadPath);
        }
        releaseUploadSdLock();
    }
}

void handleGetPhotoNoId() {
    noteActivity();
    pServer->send(400, "application/json", "{\"error\":\"invalid photo id\"}");
}

void handleGetPhoto() {
    noteActivity();
    const String raw = pServer->pathArg(0);
    uint32_t id = 0;
    if (!photoStore::parseId(raw.c_str(), id)) {
        pServer->send(400, "application/json", "{\"error\":\"invalid photo id\"}");
        return;
    }

    if (!storage::ensureMounted()) {
        pServer->send(503, "application/json", "{\"error\":\"storage unavailable\"}");
        return;
    }

    std::array<char, cfg::FILENAME_BUF_SIZE> path{};
    deepsleep::generateFilename(path.data(), path.size(), static_cast<int32_t>(id));

    storage::SdLock guard;
    if (!SD_MMC.exists(path.data())) {
        pServer->send(404, "application/json", "{\"error\":\"photo not found\"}");
        return;
    }

    File file = SD_MMC.open(path.data(), FILE_READ);
    if (!file) {
        pServer->send(503, "application/json", "{\"error\":\"storage unavailable\"}");
        return;
    }

    const size_t expected = file.size();
    const size_t sent = pServer->streamFile(file, cfg::HTTP_CONTENT_TYPE_JPEG);
    file.close();
    if (sent != expected) {
        LOG_WARNING(TAG_HTTP, "Photo %u short send (%zu/%zu)",
                    static_cast<unsigned int>(id), sent, expected);
    }
}

void handleNotFound() {
    noteActivity();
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
    pServer->enableCORS(true);
    
    pServer->on("/health", HTTP_GET, handleHealth);
    pServer->on("/status", HTTP_GET, handleStatus);
    pServer->on("/prefs", HTTP_PUT, handlePutPrefs);
    pServer->on("/upload", HTTP_POST, [](){}, handleUpload);
    pServer->on(UriBraces("/photos/{}"), HTTP_GET, handleGetPhoto);
    pServer->on("/photos", HTTP_GET, handleGetPhotoNoId);
    pServer->on("/photos/", HTTP_GET, handleGetPhotoNoId);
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
        LOG_INFO(TAG_HTTP, "HTTP server stopped");
    }
}

bool isRunning() {
    return serverRunning;
}

void handleClient() {
    if (pServer && serverRunning) {
        pServer->handleClient();
    }
}

void setActivityCallback(ActivityCallback callback) {
    s_activityCallback = callback;
}

bool isUploading() {
    // `s_uploadSdLocked` is held across the whole multi-chunk POST /upload
    // (UPLOAD_FILE_START → END/ABORTED) and released only there, so it is a
    // faithful "an upload is in flight" indicator — see handleUpload.
    return s_uploadSdLocked;
}

}
