#include "EventBus.h"

#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

#include <array>
#include <cstdio>
#include <cstring>

#include "Config.h"

namespace {

eventBus::TokenSink s_bleSink = nullptr;
eventBus::PhotoResultSink s_blePhotoSink = nullptr;
eventBus::JsonSink s_sseSink = nullptr;
eventBus::StorageFreeProvider s_storageFree = nullptr;

// Encode buffers in .bss, not on the stack: publish() is reached from the
// NimBLE host task, from loopTask and from the AsyncTCP task, and a kilobyte of
// stack on the first of those is exactly the host-task smash the NimBLE stack
// size was already raised once to avoid.
//
// Sized for the real worst case rather than a round number. The largest token is
// NETWORKS:<csv>, clamped to bleConnectivity::maxNotifyPayload() (about 509 B)
// at src/Transport.cpp, and JSON escaping can at most double it — hence 1024 for
// the escaped form. The payload then carries that token TWICE (once split into
// event/value, once whole as `token`), so the output needs a little over twice
// the escaped size.
constexpr size_t kEscapeBufSize = 1024;
constexpr size_t kEncodeBufSize = 2304;
std::array<char, kEscapeBufSize> s_escapeBuf;
std::array<char, kEncodeBufSize> s_encodeBuf;
SemaphoreHandle_t s_encodeMutex = nullptr;

// Best-effort, matching logStreamingEnqueue: a notification is not worth
// blocking a radio task for. On contention the event is dropped rather than
// queued, because a queue here would need a second buffer and an owner.
constexpr TickType_t kEncodeWaitTicks = pdMS_TO_TICKS(10);

void ensureMutex() {
    if (s_encodeMutex == nullptr) {
        s_encodeMutex = xSemaphoreCreateMutex();
    }
}

// Bounded JSON string escaper. Deliberately a local copy of the Logger's rather
// than a shared symbol: this library must not depend on Logger, and the two
// have different buffer disciplines. Returns false if `src` did not fit, in
// which case `dst` holds a valid truncated string.
bool escapeJsonInto(char* dst, size_t dstSize, const char* src) {
    if (dstSize == 0) {
        return false;
    }
    size_t j = 0;
    for (size_t i = 0; src[i] != '\0'; ++i) {
        const char c = src[i];
        const bool needsEscape = (c == '"' || c == '\\' || c == '\n' || c == '\r' || c == '\t');
        const size_t need = needsEscape ? 2u : 1u;
        if (j + need >= dstSize) {
            dst[j] = '\0';
            return false;
        }
        if (!needsEscape) {
            dst[j++] = c;
            continue;
        }
        dst[j++] = '\\';
        switch (c) {
            case '"':
                dst[j++] = '"';
                break;
            case '\\':
                dst[j++] = '\\';
                break;
            case '\n':
                dst[j++] = 'n';
                break;
            case '\r':
                dst[j++] = 'r';
                break;
            default:
                dst[j++] = 't';
                break;
        }
    }
    dst[j] = '\0';
    return true;
}

// Emit the already-encoded JSON to the SSE sink, if one is registered.
void emitSse(const char* json, size_t len) {
    if (s_sseSink != nullptr && len > 0) {
        s_sseSink(json, len);
    }
}

// Render one StatusEvent from an ALREADY-ESCAPED token.
//
// The split happens on the escaped string, not the raw one, and that is safe
// rather than merely convenient: `escapeJsonInto` never emits a ':' and never
// consumes one, so the first ':' of the escaped form is the image of the first
// ':' of the raw form. Splitting after escaping means ONE pass, one buffer, and
// `token` that IS the escaped string rather than a re-concatenation two halves
// have to be argued into agreeing with.
size_t renderFromEscaped(char* out, size_t outSize, const char* esc, uint64_t storageFree,
                         bool withStorageFree) {
    const char* colon = strchr(esc, ':');
    int written = 0;
    if (colon == nullptr) {
        written = snprintf(out, outSize,
                           "{\"event\":\"%s\",\"value\":null,\"token\":\"%s\",\"timestamp\":%lu",
                           esc, esc, static_cast<unsigned long>(millis()));
    } else {
        written = snprintf(
            out, outSize, "{\"event\":\"%.*s\",\"value\":\"%s\",\"token\":\"%s\",\"timestamp\":%lu",
            static_cast<int>(colon - esc), esc, colon + 1, esc,
            static_cast<unsigned long>(millis()));
    }
    if (written <= 0 || static_cast<size_t>(written) >= outSize) {
        return 0;
    }

    size_t len = static_cast<size_t>(written);
    if (withStorageFree) {
        const int extra = snprintf(out + len, outSize - len, ",\"storage_free\":%llu",
                                   static_cast<unsigned long long>(storageFree));
        if (extra <= 0 || static_cast<size_t>(extra) >= outSize - len) {
            return 0;
        }
        len += static_cast<size_t>(extra);
    }
    if (len + 2 > outSize) {
        return 0;
    }
    out[len++] = '}';
    out[len] = '\0';
    return len;
}

}  // namespace

namespace eventBus {
void publishBattery(battery::Snapshot snapshot) {
    char token[21];
    if (battery::formatToken(snapshot, token, sizeof(token))) publish(String(token));
}

size_t renderEvent(char* out, size_t outSize, const char* token, uint64_t storageFree,
                   bool withStorageFree) {
    if (out == nullptr || outSize == 0 || token == nullptr) {
        return 0;
    }
    // A stack scratch here, unlike publish()'s .bss one. The public callers are
    // the connect snapshot (a transport kind) and the unit tests; the photo
    // result deliberately bypasses this function precisely to keep the scratch
    // off the Core-1 photo task's frame.
    std::array<char, kEscapeBufSize> esc;
    if (!escapeJsonInto(esc.data(), esc.size(), token)) {
        return 0;
    }
    return renderFromEscaped(out, outSize, esc.data(), storageFree, withStorageFree);
}

void publish(const String& token) {
    // BLE first, and unconditionally: its sink self-gates behind NotifyGate, and
    // keeping it ahead of the SSE encode means a notification is never delayed
    // by a contended encode buffer.
    if (s_bleSink != nullptr) {
        s_bleSink(token);
    }
    if (s_sseSink == nullptr) {
        return;
    }

    ensureMutex();
    if (s_encodeMutex == nullptr) {
        return;
    }
    if (xSemaphoreTake(s_encodeMutex, kEncodeWaitTicks) != pdTRUE) {
        return;  // best-effort, see kEncodeWaitTicks
    }
    // The sink runs UNDER the mutex, which is what keeps this path off the stack
    // entirely — copying the rendered event out first would put the whole
    // payload back on the caller's frame, which is the cost the .bss buffers
    // exist to avoid.
    //
    // Safe because the mutex is private to this module and the lock order is
    // one-way: the SSE sink is the only thing called under it, and no path
    // acquires an lwIP or AsyncTCP lock and then publishes. The AsyncTCP task
    // does publish (POST /bluetooth answers TRANSPORT:), but from a request
    // handler, not from inside a send().
    if (escapeJsonInto(s_escapeBuf.data(), s_escapeBuf.size(), token.c_str())) {
        const size_t len =
            renderFromEscaped(s_encodeBuf.data(), s_encodeBuf.size(), s_escapeBuf.data(), 0, false);
        if (len > 0) {
            s_sseSink(s_encodeBuf.data(), len);
        }
    }
    xSemaphoreGive(s_encodeMutex);
}

void publishConnected(const String& mode) { publish("CONNECTED:" + mode); }
void publishWifiFailed() { publish(cfg::BLE_PAYLOAD_WIFI_FAILED); }
void publishWifiReady(const String& ip) { publish(String(cfg::BLE_PAYLOAD_WIFI_READY) + ":" + ip); }
void publishNetworks(const String& csv) { publish(String(cfg::BLE_PAYLOAD_NETWORKS) + ":" + csv); }
void publishTransport(const String& kind) {
    publish(String(cfg::BLE_PAYLOAD_TRANSPORT) + ":" + kind);
}
void publishCameraSettings(const String& csv) { publish("CAM:" + csv); }
void publishClock(const String& csv) { publish("CLOCK:" + csv); }
void publishSwitching(const String& kind) {
    publish(String(cfg::BLE_PAYLOAD_SWITCHING) + ":" + kind);
}
void publishSwitchFailed(const String& kind) {
    publish(String(cfg::BLE_PAYLOAD_SWITCH_FAILED) + ":" + kind);
}
void publishGoingToSleep() { publish(cfg::BLE_PAYLOAD_GOING_TO_SLEEP); }

void publishPhotoResult(bool ok, uint32_t id) {
    // The BLE half is the unmodified single-gate call — see the header.
    if (s_blePhotoSink != nullptr) {
        s_blePhotoSink(ok, id);
    }
    if (s_sseSink == nullptr) {
        return;
    }
    // Digits only, so no escaping and no shared buffer: this runs on the Core-1
    // photo task and must not contend with anything.
    std::array<char, 32> token;
    if (ok) {
        snprintf(token.data(), token.size(), "%s:%lu", cfg::BLE_PAYLOAD_PHOTO,
                 static_cast<unsigned long>(id));
    } else {
        snprintf(token.data(), token.size(), "%s", cfg::BLE_PAYLOAD_PHOTO_FAILED);
    }
    // renderFromEscaped, not renderEvent: the token is digits and underscores,
    // so escaping is a no-op, and going through renderEvent would put its 1 KB
    // scratch on the Core-1 photo task's frame on top of the camera and SD call
    // chain that its stack was sized for.
    std::array<char, 160> json;
    emitSse(json.data(), renderFromEscaped(json.data(), json.size(), token.data(), 0, false));
}

size_t renderSnapshot(char* out, size_t outSize, const char* transportKind) {
    std::array<char, 64> token;
    snprintf(token.data(), token.size(), "%s:%s", cfg::BLE_PAYLOAD_TRANSPORT,
             transportKind != nullptr ? transportKind : "idle");
    const uint64_t freeBytes = (s_storageFree != nullptr) ? s_storageFree() : 0;
    return renderEvent(out, outSize, token.data(), freeBytes, s_storageFree != nullptr);
}

void setBleSink(TokenSink sink, PhotoResultSink photoSink) {
    s_bleSink = sink;
    s_blePhotoSink = photoSink;
}

void setSseSink(JsonSink sink) { s_sseSink = sink; }

void clearSinks() {
    s_bleSink = nullptr;
    s_blePhotoSink = nullptr;
    s_sseSink = nullptr;
}

void setStorageFreeProvider(StorageFreeProvider provider) { s_storageFree = provider; }

}  // namespace eventBus
