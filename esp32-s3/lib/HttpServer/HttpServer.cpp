#include "HttpServer.h"
#include "Config.h"
#include "Logger.h"
#include "WifiManager.h"

#include <WebServer.h>
#include <SD_MMC.h>
#include <ArduinoJson.h>

static WebServer* pServer = nullptr;
static bool serverRunning = false;

void handleHealth() {
    pServer->send(200, "application/json", "{\"status\":\"ok\"}");
}

void handleStatus() {
    JsonDocument doc;
    doc["mode"] = wifiManager::getMode() == wifiManager::WifiMode::STA ? "STA" :
                  wifiManager::getMode() == wifiManager::WifiMode::AP ? "AP" :
                  wifiManager::getMode() == wifiManager::WifiMode::HOTSPOT ? "HOTSPOT" : "IDLE";
    doc["ip"] = wifiManager::getIPAddress();
    doc["ssid"] = wifiManager::getSSID();
    doc["rssi"] = wifiManager::getRSSI();
    doc["storage_free"] = SD_MMC.totalBytes() - SD_MMC.usedBytes();
    
    String response;
    serializeJson(doc, response);
    pServer->send(200, "application/json", response);
}

void handleUpload() {
    HTTPUpload& upload = pServer->upload();
    static File uploadFile;
    
    if (upload.status == UPLOAD_FILE_START) {
        uint64_t freeSpace = SD_MMC.totalBytes() - SD_MMC.usedBytes();
        if (freeSpace < 1024) {
            pServer->send(507, "application/json", "{\"error\":\"storage full\"}");
            return;
        }
        
        String path = String(cfg::UPLOAD_DIR) + "/" + String(millis()) + "_" + upload.filename;
        uploadFile = SD_MMC.open(path, FILE_WRITE);
        LOG_INFO(TAG_HTTP, "Upload started: %s", path.c_str());
    } else if (upload.status == UPLOAD_FILE_WRITE) {
        if (uploadFile) {
            uploadFile.write(upload.buf, upload.currentSize);
        }
    } else if (upload.status == UPLOAD_FILE_END) {
        if (uploadFile) {
            uploadFile.close();
            LOG_INFO(TAG_HTTP, "Upload complete: %zu bytes", upload.totalSize);
        }
        pServer->send(200, "application/json", "{\"success\":true}");
    }
}

void handleNotFound() {
    pServer->send(404, "application/json", "{\"error\":\"not found\"}");
}

namespace httpServer {

void start() {
    if (pServer) {
        LOG_WARNING(TAG_HTTP, "HTTP server already running");
        return;
    }
    
    pServer = new WebServer(80);
    
    pServer->on("/health", HTTP_GET, handleHealth);
    pServer->on("/status", HTTP_GET, handleStatus);
    pServer->on("/upload", HTTP_POST, [](){}, handleUpload);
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

}
