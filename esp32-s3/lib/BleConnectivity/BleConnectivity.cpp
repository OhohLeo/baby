#include "BleConnectivity.h"

#include <NimBLEDevice.h>
#include <WiFi.h>
#include <esp_wifi.h>

#include <atomic>

#include "BleLogStreaming.h"
#include "Config.h"
#include "Logger.h"
#include "RgbLed.h"

static NimBLEServer* pServer = nullptr;
static NimBLECharacteristic* pCommandChar = nullptr;
static NimBLECharacteristic* pStatusChar = nullptr;
static NimBLECharacteristic* pLogControlChar = nullptr;
static NimBLECharacteristic* pLogStreamChar = nullptr;
static bleConnectivity::CommandCallback commandCallback = nullptr;
static bleConnectivity::ActivityCallback activityCallback = nullptr;
static bleConnectivity::DisconnectCallback disconnectCallback = nullptr;

volatile bool linkReadyEmitted = false;
static bool s_statusSubscribed = false;
static bool s_initialized = false;
// True while teardown() is routing the stack down (R2 #1). ServerCallbacks::
// onDisconnect checks this and suppresses the disconnectCallback() (so main
// doesn't queue a Wi-Fi teardown for the radio we just brought up) and the
// advertising resume (BLE is going down, not the central).
static bool s_inTeardown = false;

// Advertiser state. `advertising` backs isAdvertising(); `advertisingConfigured`
// makes the one-shot payload setup in startAdvertising() idempotent.
static bool advertising = false;
static bool advertisingConfigured = false;

// --- Cross-core notify gate --------------------------------------------------
// The characteristic pointers above are read from THREE contexts: loop()
// (Core 0), the NimBLE host task (Command writes), and the Core-1 photo task
// (PHOTO:/PHOTO_FAILED). Only teardown() frees them, via
// NimBLEDevice::deinit(true) — which destroys NimBLEServer and every
// NimBLECharacteristic. A bare `if (pStatusChar)` null check is TOCTOU against
// that: the pointers are nulled only AFTER deinit returns, so a notifier can
// pass the check and then dereference freed heap.
//
// The gate makes the two orderings mutually exclusive with sequentially
// consistent atomics:
//   * a notifier increments s_notifyInFlight and THEN reads s_shuttingDown;
//   * teardown() stores s_shuttingDown and THEN waits for s_notifyInFlight==0.
// So a notifier either registered before the flag was set (teardown waits for
// it) or observes the flag and bails without touching a pointer. No mutex,
// therefore no way to deadlock nimble_port_stop() against a host task parked
// on our own lock.
static std::atomic<bool> s_shuttingDown{false};
static std::atomic<int> s_notifyInFlight{0};

namespace {
class NotifyGate {
   public:
    NotifyGate() {
        s_notifyInFlight.fetch_add(1);
        open_ = !s_shuttingDown.load();
        if (!open_) {
            s_notifyInFlight.fetch_sub(1);
        }
    }
    ~NotifyGate() {
        if (open_) {
            s_notifyInFlight.fetch_sub(1);
        }
    }
    bool open() const { return open_; }
    NotifyGate(const NotifyGate&) = delete;
    NotifyGate& operator=(const NotifyGate&) = delete;

   private:
    bool open_;
};
}  // namespace

class CommandCallbackHandler : public NimBLECharacteristicCallbacks {
    void onWrite(NimBLECharacteristic* pCharacteristic, NimBLEConnInfo& connInfo) override {
        std::string value = pCharacteristic->getValue();
        LOG_INFO(TAG_BLE, "Command received: %s", value.c_str());

        // EVERY Command write is BLE activity, not just the PING keep-alive.
        // The hook does two things for the owner: it defers the inactivity
        // timeout, and it promotes the active transport Idle → BleActive so
        // `TRANSPORT:ble` (and HTTP `current_transport`) describe the channel
        // the app is actually talking on. Gating it on PING alone left a
        // freshly-provisioned session reporting `idle` for up to a full
        // heartbeat period, and made the SWITCH:ble no-op guard miss.
        //
        // It stays deliberately separate from commandCallback: only the
        // latter carries app-level side effects (LongPressWindow → PhotoWake
        // promotion), which a link-level heartbeat must not trigger.
        if (activityCallback) {
            activityCallback();
        }

        if (bleConnectivity::isPingPayload(value)) {
            // PING short-circuits before handleBleCommand, so its LED flash is
            // emitted here (non-PING commands flash once via handleBleCommand's
            // entry hook). One flash per write — matches esp32_spec.md §6
            // ("rgb: command flash exactly once per write").
            rgbLed::flashCommand();
            if (pStatusChar) {
                pStatusChar->setValue(cfg::BLE_PAYLOAD_PONG);
                pStatusChar->notify();
                LOG_INFO(TAG_BLE, "PONG emitted");
            }
            return;
        }

        if (commandCallback) {
            commandCallback(String(value.c_str()));
        } else {
            LOG_WARNING(TAG_BLE, "Unknown command ignored: %s", value.c_str());
        }
    }
};

static CommandCallbackHandler commandHandler;

// Log Control (a1b2c3d4-...567b) writes carry exactly one uint8 opcode.
// Forward to bleLogStreaming for decode (idempotency + unknown opcode handling
// per feature.md §2 / contracts/ble/gatt-profile.yaml).
class LogControlCallbackHandler : public NimBLECharacteristicCallbacks {
    void onWrite(NimBLECharacteristic* pCharacteristic, NimBLEConnInfo& connInfo) override {
        std::string value = pCharacteristic->getValue();
        if (value.empty()) {
            LOG_WARNING(TAG_BLE, "Log Control write with empty payload ignored");
            return;
        }
        bleLogStreaming::onLogControlWrite(static_cast<uint8_t>(value[0]));
    }
};

static LogControlCallbackHandler logControlHandler;

class ServerCallbacks : public NimBLEServerCallbacks {
    void onConnect(NimBLEServer* pServer, NimBLEConnInfo& connInfo) override {
        rgbLed::onBleConnected();  // LED → solid blue (esp32_spec.md §4.5.5)
        linkReadyEmitted = false;
        // Capture the post-connect peer MTU. The MTU exchange that finalizes the
        // negotiated value arrives later (onMTUChange below); caching here too
        // means a START opcode written immediately after connect sees the
        // pre-exchange value (23) and is refused by the
        // `mtu < BLE_MTU_MIN_STREAMING` guard rather than streaming 253-byte
        // fragments into a 23-byte link.
        //
        // connHandle 0 is a VALID NimBLE connection handle (the one assigned to
        // the first central), so it must not be treated as "no connection" —
        // query getPeerMTU unconditionally, and never seed the cache with the
        // 256 floor, which would itself pass the guard.
        uint16_t connHandle = connInfo.getConnHandle();
        uint16_t mtu = pServer->getPeerMTU(connHandle);
        bleLogStreaming::onNegotiatedMtu(mtu);
        // Wi-Fi-friendly link params from the first connection event: 100–200 ms
        // interval, slave latency 4 (skip up to 4 events), 4 s supervision.
        // Units match NimBLE updateConnParams (interval = 1.25 ms, timeout = 10 ms).
        pServer->updateConnParams(connHandle, cfg::BLE_WIFI_COEX_CONN_INTERVAL_MIN,
                                  cfg::BLE_WIFI_COEX_CONN_INTERVAL_MAX, cfg::BLE_WIFI_COEX_LATENCY,
                                  cfg::BLE_CONN_SUPERVISION_TIMEOUT);
        LOG_INFO(TAG_BLE, "Central connected, MTU=%u (conn_handle=%u) coex params %u-%u lat=%u",
                 static_cast<unsigned int>(mtu), static_cast<unsigned int>(connHandle),
                 static_cast<unsigned int>(cfg::BLE_WIFI_COEX_CONN_INTERVAL_MIN),
                 static_cast<unsigned int>(cfg::BLE_WIFI_COEX_CONN_INTERVAL_MAX),
                 static_cast<unsigned int>(cfg::BLE_WIFI_COEX_LATENCY));
    }

    void onMTUChange(uint16_t mtu, NimBLEConnInfo& connInfo) override {
        // Cache the negotiated MTU when the central/peripheral MTU exchange
        // (triggered by NimBLEDevice::setMTU(512)) completes. This is the
        // canonical update point for the refuse-below-256 START guard and
        // for the per-notify fragment cap `min(MTU,512)-3`.
        bleLogStreaming::onNegotiatedMtu(mtu);
        LOG_INFO(TAG_BLE, "Negotiated MTU updated=%u", static_cast<unsigned int>(mtu));
    }

    void onDisconnect(NimBLEServer* pServer, NimBLEConnInfo& connInfo, int reason) override {
        (void)pServer;
        (void)connInfo;
        linkReadyEmitted = false;
        s_statusSubscribed = false;
        // Streaming teardown BEFORE the existing `startAdvertising()` so
        // (a) the producer (logger::log) stops enqueuing into a teardown-bound
        // BLE ring, and (b) the `log_ble_stream` never notifies the
        // previously-subscribed central after the link dropped. The
        // `bleLogStreaming::onDisconnect()` helper flips streaming off,
        // clears central-subscribed, zeroes the cached MTU, and drops the
        // ring buffer.
        bleLogStreaming::onDisconnect();
        // R2 #1 transport teardown: when teardown() routes the stack down it
        // calls NimBLEDevice::deinit(true), which fires onDisconnect for any
        // connected central. Suppress the legacy "central gone → tear Wi-Fi
        // down + restart BLE advertising" side-effects (the device is going
        // Wi-Fi-active on purpose); the central should observe a clean
        // disconnect (analogous to GOING_TO_SLEEP).
        if (s_inTeardown) {
            LOG_INFO(TAG_BLE, "Central disconnected during transport teardown, reason=0x%04x",
                     static_cast<unsigned int>(reason));
            return;
        }
        // reason is a NimBLE HCI status (often BLE_HS_HCI_ERR(hci_code)).
        // Desktop Web Bluetooth (BlueZ) has been observed to drop within tens
        // of ms after connect when advertising preferred intervals are too
        // aggressive; logging the code makes that diagnosable on-serial.
        LOG_INFO(TAG_BLE, "Central disconnected, reason=0x%04x, resuming advertising",
                 static_cast<unsigned int>(reason));
        // Ask main to drop Wi-Fi / HTTP / mDNS on the loop task — do not call
        // wifiManager from the NimBLE host (stack + re-entrancy). Advertising
        // resumes so the app can reconnect; only the departed session's LAN
        // path is torn down.
        if (disconnectCallback) {
            disconnectCallback();
        }
        NimBLEDevice::getAdvertising()->start();
        // Keep isAdvertising() honest: this path restarts the advertiser
        // without going through bleConnectivity::startAdvertising().
        advertising = true;
        rgbLed::onBleDisconnected();  // LED → back to advertising blink (§4.5.5)
    }
};

static ServerCallbacks serverCallbacks;

// NimBLE auto-creates the 0x2902 CCCD for NOTIFY characteristics and fires
// NimBLECharacteristicCallbacks::onSubscribe when a client writes the CCCD,
// replacing the manual BLE2902 + BLEDescriptorCallbacks::onWrite path used
// under Bluedroid. `subValue` bit 0 = notifications, bit 1 = indications;
// enabling either counts as "central subscribed" for a NOTIFY-only char.
class StatusCharCallbacks : public NimBLECharacteristicCallbacks {
    void onSubscribe(NimBLECharacteristic* pCharacteristic, NimBLEConnInfo& connInfo,
                     uint16_t subValue) override {
        // Mirror the original Status CCCD handler: emit LINK_READY when the
        // central enables notifications (Status is NOTIFY-only, so subValue
        // bit 0 is the only one that can be set).
        s_statusSubscribed = (subValue != 0);
        if (subValue != 0) {
            bleConnectivity::emitLinkReady();
        }
    }

    void onStatus(NimBLECharacteristic* pCharacteristic, int code) override {
        // NimBLE calls this after a notify/indicate attempt. Non-zero usually
        // means the PDU never left (CCCD off, link busy, length > MTU-3) —
        // the LOG_DEBUG in notifyStatus alone cannot see that failure.
        if (code != 0) {
            LOG_WARNING(TAG_BLE, "Status notify failed status=%d len=%u", code,
                        static_cast<unsigned int>(pCharacteristic->getValue().size()));
        }
    }
};

static StatusCharCallbacks statusCharCallbacks;

// Log Stream CCCD subscription: the central writing the CCCD (enable/disable
// notifications) flips the `bleLogStreaming::s_centralSubscribed` flag via
// onSubscribe. The stream task gates `notify()` on this flag so notifications
// never go into an unsubscribed peer.
class LogStreamCharCallbacks : public NimBLECharacteristicCallbacks {
    void onSubscribe(NimBLECharacteristic* pCharacteristic, NimBLEConnInfo& connInfo,
                     uint16_t subValue) override {
        // bit 0 = notifications, bit 1 = indications; enabling either counts
        // as "central subscribed" for Log Stream's NOTIFY-only characteristic.
        bool enabled = (subValue != 0);
        bleLogStreaming::onStreamCccdEnabled(enabled);
    }
};

static LogStreamCharCallbacks logStreamCharCallbacks;

namespace bleConnectivity {

void init() {
    if (s_initialized) {
        return;
    }
    // Belt-and-braces against the ESP-IDF abort "Should enable WiFi modem
    // sleep when both WiFi and Bluetooth are enabled": if any Wi-Fi radio is
    // still up when BLE comes (back) to life, modem sleep must be re-enabled
    // BEFORE NimBLE init. Today's callers tear Wi-Fi down first
    // (shutdownWifiSurface → disconnect → init), but
    // wifiManager::disablePowerSave() runs under the exclusivity invariant and
    // any future path that re-raises BLE beside a live radio would otherwise
    // hard-abort the firmware.
    // esp_wifi_set_ps directly: WiFi.setSleep() only reaches the driver when
    // the STA bit is set, so it would leave an AP-only radio at PS_NONE.
    wifi_mode_t wifiMode = WIFI_MODE_NULL;
    if (esp_wifi_get_mode(&wifiMode) == ESP_OK && wifiMode != WIFI_MODE_NULL) {
        (void)WiFi.setSleep(WIFI_PS_MIN_MODEM);
        (void)esp_wifi_set_ps(WIFI_PS_MIN_MODEM);
    }
    NimBLEDevice::init(cfg::BLE_DEVICE_NAME);
    // Bump the negotiated MTU to the contract-pinned target (512) before
    // createServer(). NimBLE supports up to 512; the device later REFUSES to
    // start log streaming if the negotiated MTU drops below BLE_MTU_MIN_STREAMING
    // (256). See feature.md §2 / contracts/ble/gatt-profile.yaml.
    NimBLEDevice::setMTU(cfg::BLE_MTU_TARGET);

    pServer = NimBLEDevice::createServer();
    // `serverCallbacks` is a file-static (not heap-allocated). NimBLE's
    // setCallbacks defaults deleteCallbacks=true, which would `delete` that
    // static from ~NimBLEServer during NimBLEDevice::deinit(true) and trip
    // heap_caps_free("free() target pointer is outside heap areas"). Pass
    // false so ownership stays with us.
    pServer->setCallbacks(&serverCallbacks, false);

    NimBLEService* pBabyControl = pServer->createService(cfg::BLE_SERVICE_BABY_CONTROL);

    pCommandChar =
        pBabyControl->createCharacteristic(cfg::BLE_CHAR_COMMAND, NIMBLE_PROPERTY::WRITE);
    pCommandChar->setCallbacks(&commandHandler);

    // Status — device→app notifications. NimBLE auto-creates the 0x2902 CCCD;
    // the onSubscribe handler above emits LINK_READY when the central
    // subscribes, mirroring the Bluedroid BLE2902 + descriptor-callback path.
    pStatusChar = pBabyControl->createCharacteristic(cfg::BLE_CHAR_STATUS, NIMBLE_PROPERTY::NOTIFY);
    pStatusChar->setCallbacks(&statusCharCallbacks);

    // Log Control — app→device Start/Stop for log streaming (uint8 opcode).
    // Spec §4 / contracts/ble/gatt-profile.yaml defines the on-wire opcodes
    // (START=0x01, STOP=0x00, 0x02–0xFF unknown→WARNING+ignore). The
    // `onWrite` callback decoding those opcodes lives in
    // `bleLogStreaming::onLogControlWrite` (forwarded via
    // `LogControlCallbackHandler`).
    // WRITE_NR is required, not optional: feature.md §2 pins the opcode writes
    // as write-without-response-class, and both app paths issue them that way
    // (ble-plx `writeCharacteristicWithoutResponseForDevice`, Web Bluetooth
    // `writeValueWithoutResponse`). Without the WRITE_NR bit the stack rejects
    // those writes and START/STOP never reach the device. WRITE stays
    // advertised so a with-response client also works.
    pLogControlChar = pBabyControl->createCharacteristic(
        cfg::BLE_CHAR_LOG_CONTROL, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR);
    pLogControlChar->setCallbacks(&logControlHandler);

    // Log Stream — device→app notifications of UTF-8 log lines. NimBLE
    // auto-creates the 0x2902 CCCD; the onSubscribe handler flips the
    // `bleLogStreaming::s_centralSubscribed` flag so the `log_ble_stream`
    // task gates `notify()` on subscription state.
    pLogStreamChar =
        pBabyControl->createCharacteristic(cfg::BLE_CHAR_LOG_STREAM, NIMBLE_PROPERTY::NOTIFY);
    pLogStreamChar->setCallbacks(&logStreamCharCallbacks);

    NimBLEService* pDeviceInfo = pServer->createService("0000180a-0000-1000-8000-00805f9b34fb");
    NimBLECharacteristic* pFirmwareRevision = pDeviceInfo->createCharacteristic(
        "00002a26-0000-1000-8000-00805f9b34fb", NIMBLE_PROPERTY::READ);
    pFirmwareRevision->setValue(cfg::FIRMWARE_REVISION);

    // NimBLE 2.x auto-starts all services when the GATT server starts; the
    // server itself is started lazily by `NimBLEAdvertising::start()` (called
    // from bleConnectivity::startAdvertising()). The legacy explicit
    // `pService->start()` calls are removed — they were a deprecated no-op.

    // Initialize BLE log streaming subsystem. `init(pLogStreamChar)` allocates
    // the BLE log ring mutex, zeroes the ring, caches the Log Stream
    // characteristic pointer, and spawns the `log_ble_stream` FreeRTOS task
    // (4096 B stack, core 0) that drains the ring → notifies the central one
    // line per notify when both streaming is on and a peer has subscribed via
    // the Log Stream CCCD.
    bleLogStreaming::init(pLogStreamChar);

    // Register the BLE log sink with the Logger so `logger::log()` enqueues
    // the same `json_line` payload Serial/SD emit when streaming is active.
    // Inverts the dependency so the Logger lib never needs to know about
    // BLE headers (PlatformIO LDF would otherwise not propagate the NimBLE
    // headers into the Logger library compile path).
    logger::setBleLogSink(&bleLogStreaming::logStreamingEnqueue);

    s_initialized = true;
    LOG_INFO(TAG_BLE, "BLE GATT server initialized");
}

// Wait for every in-flight notifier to leave the characteristic pointers.
// Bounded: a stuck notifier must not wedge a transport switch forever, so on
// expiry we log and proceed (the residual exposure is strictly smaller than
// not waiting at all, which is what the pre-fix code did).
static void quiesceNotifiers() {
    const uint32_t deadline = millis() + cfg::BLE_TEARDOWN_QUIESCE_MS;
    while (s_notifyInFlight.load() > 0 && static_cast<int32_t>(millis() - deadline) < 0) {
        delay(1);
    }
    const int stragglers = s_notifyInFlight.load();
    if (stragglers > 0) {
        LOG_WARNING(TAG_BLE, "BLE teardown: %d notifier(s) still in flight after %lu ms",
                    stragglers, static_cast<unsigned long>(cfg::BLE_TEARDOWN_QUIESCE_MS));
    }
}

void teardown() {
    // R2 #1 inactive-radio full teardown (esp32_spec §4.3). Called from
    // finalizeWifiBringUp AFTER setActiveTransport(Wifi*) emits
    // TRANSPORT:wifi_*, and from the pre-deep-sleep radio shutdown.
    // Idempotent — a no-op if BLE was never initialised (or already torn down).
    if (!s_initialized) {
        return;
    }
    // Sampled BEFORE the notify gate closes (isCentralConnected() reads false
    // once s_shuttingDown is set): whether anything was listening is what
    // decides the flush window in step 2.
    const bool hadListener = isCentralConnected() || isStatusSubscribed();
    s_inTeardown = true;  // suppress onDisconnect's Wi-Fi teardown + ad resume
    stopAdvertising();

    // 1. Close the notify gate, then drain notifiers that are already inside
    //    a setValue()/notify() pair. Without this the Core-1 photo task and
    //    the NimBLE host task can be mid-dereference when deinit() frees the
    //    characteristics below.
    s_shuttingDown.store(true);
    quiesceNotifiers();

    // 2. Let the PDUs the caller queued immediately before this call
    //    (CONNECTED:<mode>, WIFI_READY:<ip>, TRANSPORT:wifi_*) reach the air.
    //    notify() is fire-and-forget: the controller ships on the next
    //    connection event, which at the coex params is up to
    //    (1 + latency) * intervalMax away — so without this window all three
    //    die inside nimble_port_stop() and the app never learns the IP.
    //    Only when someone was listening: a boot rejoin or an HTTP-initiated
    //    AP raise has no central, so those PDUs were dropped before they were
    //    ever queued and this would just stall loop() for over a second at
    //    exactly the moment the HTTP surface comes up.
    if (hadListener) {
        delay(cfg::BLE_NOTIFY_FLUSH_MS);
    }

    // 3. Stop the BLE log stream AND drop the cached Log Stream
    //    characteristic, waiting for the `log_ble_stream` task to leave its
    //    notify batch. `onDisconnect()` alone clears only the gating flags —
    //    the task can already be past them, holding the raw pointer that
    //    deinit() is about to free.
    bleLogStreaming::clearStreamCharacteristic();

    linkReadyEmitted = false;
    s_statusSubscribed = false;
    // NimBLEDevice::deinit(true) releases the BLE controller + host task; it
    // invokes onDisconnect for any connected central, which (because
    // s_inTeardown is true) only logs without queueing a Wi-Fi teardown.
    NimBLEDevice::deinit(true);
    pServer = nullptr;
    pCommandChar = nullptr;
    pStatusChar = nullptr;
    pLogControlChar = nullptr;
    pLogStreamChar = nullptr;
    advertising = false;
    advertisingConfigured = false;
    s_initialized = false;  // so a subsequent init() rebuilds the GATT server.
    s_inTeardown = false;
    // Re-open the gate last: the pointers are null now, so notifiers take the
    // cheap null check and a later init() finds a usable stack.
    s_shuttingDown.store(false);
    LOG_INFO(TAG_BLE, "BLE torn down after transport switch (central disconnected)");
}

void startAdvertising() {
    // The NimBLE stack must be up. After teardown() the host is de-inited and
    // m_synced is false: getAdvertising() would heap-allocate a fresh
    // NimBLEAdvertising against a dead stack (leaked), start() would bail at
    // "Host not synced!", and the old code still latched advertising = true —
    // so isAdvertising() lied, every later long press took the "already
    // advertising" branch, and nothing was ever on the air again. Callers that
    // legitimately want BLE back (processPendingSwitch) call init() first.
    if (!s_initialized) {
        LOG_WARNING(TAG_BLE, "startAdvertising ignored — BLE stack is down (call init() first)");
        return;
    }
    NimBLEAdvertising* pAdvertising = NimBLEDevice::getAdvertising();
    // The payload setup is additive — addServiceUUID() appends to the
    // advertisement data every call, so repeating it would grow the packet
    // past the 31-byte limit. Configure once, then only (re)start.
    if (!advertisingConfigured) {
        pAdvertising->addServiceUUID(cfg::BLE_SERVICE_BABY_CONTROL);
        pAdvertising->enableScanResponse(true);
        // Prefer connection intervals that desktop BlueZ / Chrome Web Bluetooth
        // will accept, while leaving RF for Wi-Fi (100–200 ms). Slave latency
        // is applied after connect via updateConnParams — advertising only
        // carries the interval range.
        pAdvertising->setPreferredParams(cfg::BLE_ADV_CONN_INTERVAL_MIN,
                                         cfg::BLE_ADV_CONN_INTERVAL_MAX);
        // NimBLE 2.x no longer advertises the device name by default; set it
        // explicitly so the app still sees "baby" in scan results (mirrors
        // Bluedroid, which auto-advertised the init() name).
        pAdvertising->setName(cfg::BLE_DEVICE_NAME);
        advertisingConfigured = true;
    }
    // Honour the return: a failed start must NOT leave isAdvertising() true,
    // or the "start it if it isn't already" callers permanently believe the
    // advertiser is up.
    if (!pAdvertising->start()) {
        LOG_ERROR(TAG_BLE, "BLE advertising failed to start");
        advertising = false;
        return;
    }
    advertising = true;
    LOG_INFO(TAG_BLE, "BLE advertising started");
}

void stopAdvertising() {
    if (!s_initialized) {
        advertising = false;
        return;  // stack already down; nothing to stop
    }
    NimBLEDevice::getAdvertising()->stop();
    advertising = false;
    LOG_INFO(TAG_BLE, "BLE advertising stopped");
}

bool isAdvertising() { return advertising; }

bool isInitialized() { return s_initialized; }

void notifyStatus(const String& payload) {
    NotifyGate gate;
    if (!gate.open() || pStatusChar == nullptr) {
        return;
    }
    pStatusChar->setValue(payload.c_str());
    pStatusChar->notify();
    LOG_DEBUG(TAG_BLE, "BLE notify: %s", payload.c_str());
}

void notifyConnected(const String& mode) { notifyStatus("CONNECTED:" + mode); }

void notifyWifiFailed() { notifyStatus(cfg::BLE_PAYLOAD_WIFI_FAILED); }

void notifyWifiReady(const String& ip) {
    notifyStatus(String(cfg::BLE_PAYLOAD_WIFI_READY) + ":" + ip);
}

void notifyNetworks(const String& csv) {
    // An empty `csv` produces the literal `"NETWORKS:"` (zero-networks
    // sentinel per gatt-profile.yaml's NETWORKS:<csv> empty-tail rule) — no
    // special-case branch needed; the concatenation already yields it.
    notifyStatus(String(cfg::BLE_PAYLOAD_NETWORKS) + ":" + csv);
}

void notifyTransport(const String& kind) {
    notifyStatus(String(cfg::BLE_PAYLOAD_TRANSPORT) + ":" + kind);
}

void notifyCameraSettings(const String& csv) { notifyStatus("CAM:" + csv); }

void notifySwitching(const String& kind) {
    notifyStatus(String(cfg::BLE_PAYLOAD_SWITCHING) + ":" + kind);
}

void notifySwitchFailed(const String& kind) {
    notifyStatus(String(cfg::BLE_PAYLOAD_SWITCH_FAILED) + ":" + kind);
}

void notifyPhoto(uint32_t id) {
    // String(uint32_t) renders unpadded decimal — the canonical wire form.
    notifyStatus(String(cfg::BLE_PAYLOAD_PHOTO) + ":" + String(id));
}

void notifyPhotoFailed() { notifyStatus(cfg::BLE_PAYLOAD_PHOTO_FAILED); }

void notifyPhotoResult(bool ok, uint32_t id) {
    // Single entry point for the Core-1 photo task. The subscribed check and
    // the notify happen under ONE gate acquisition: doing them as separate
    // calls (isCentralConnected() && isStatusSubscribed(), then notifyPhoto())
    // leaves a window where Core 0 tears the stack down in between, so the
    // notify lands on freed characteristics.
    NotifyGate gate;
    if (!gate.open() || pStatusChar == nullptr || !s_statusSubscribed) {
        return;
    }
    const String payload = ok ? (String(cfg::BLE_PAYLOAD_PHOTO) + ":" + String(id))
                              : String(cfg::BLE_PAYLOAD_PHOTO_FAILED);
    pStatusChar->setValue(payload.c_str());
    pStatusChar->notify();
    LOG_DEBUG(TAG_BLE, "BLE notify: %s", payload.c_str());
}

bool isStatusSubscribed() { return s_statusSubscribed; }

static void renegotiateConnParams(uint16_t intervalMin, uint16_t intervalMax, uint16_t latency,
                                  const char* reason) {
    if (pServer == nullptr) {
        return;
    }
    const uint8_t n = pServer->getConnectedCount();
    if (n == 0) {
        return;
    }
    for (uint8_t i = 0; i < n; ++i) {
        NimBLEConnInfo info = pServer->getPeerInfo(i);
        const uint16_t handle = info.getConnHandle();
        pServer->updateConnParams(handle, intervalMin, intervalMax, latency,
                                  cfg::BLE_CONN_SUPERVISION_TIMEOUT);
        LOG_INFO(TAG_BLE, "Renegotiated BLE conn_handle=%u for %s (%u-%u lat=%u)",
                 static_cast<unsigned int>(handle), reason, static_cast<unsigned int>(intervalMin),
                 static_cast<unsigned int>(intervalMax), static_cast<unsigned int>(latency));
    }
}

void onWifiUp() {
    // 100–200 ms + latency 4: peripheral may skip up to 4 connection events,
    // freeing RF for STA DHCP/ARP/HTTP while keeping the GATT link.
    renegotiateConnParams(cfg::BLE_WIFI_COEX_CONN_INTERVAL_MIN,
                          cfg::BLE_WIFI_COEX_CONN_INTERVAL_MAX, cfg::BLE_WIFI_COEX_LATENCY,
                          "Wi-Fi coex");
}

void onWifiDown() {
    // Wi-Fi gone — drop latency so Status/PING stay responsive.
    renegotiateConnParams(cfg::BLE_ADV_CONN_INTERVAL_MIN, cfg::BLE_ADV_CONN_INTERVAL_MAX,
                          0 /*latency*/, "Wi-Fi down");
}

size_t maxNotifyPayload() {
    // `min(negotiatedMTU, 512) - 3` with the 23-BLE-ATT-default floor. The
    // cached MTU is maintained by `bleLogStreaming::onNegotiatedMtu`
    // (fed from onConnect / onMTUChange). Returns `size_t` so budget
    // arithmetic in `main.cpp`'s `SCAN_WIFI` case stays unsigned.
    uint16_t mtu = bleLogStreaming::getNegotiatedMtu();
    uint16_t clamped = (mtu < 23u) ? 23u : (mtu > cfg::BLE_MTU_TARGET ? cfg::BLE_MTU_TARGET : mtu);
    return static_cast<size_t>(clamped) - 3u;
}

NimBLECharacteristic* getCommandCharacteristic() { return pCommandChar; }

void setActivityCallback(ActivityCallback callback) { activityCallback = callback; }

void setDisconnectCallback(DisconnectCallback callback) { disconnectCallback = callback; }

bool isCentralConnected() {
    // Same gate as the notify path: pServer is destroyed by deinit() before it
    // is nulled, so an unguarded read can call getConnectedCount() on a
    // destroyed object from Core 1.
    NotifyGate gate;
    return gate.open() && pServer != nullptr && pServer->getConnectedCount() > 0;
}

void setCommandCallback(CommandCallback callback) { commandCallback = callback; }

void emitLinkReady() {
    if (!linkReadyEmitted) {
        linkReadyEmitted = true;
        if (pStatusChar) {
            pStatusChar->setValue(cfg::BLE_PAYLOAD_LINK_READY);
            pStatusChar->notify();
            LOG_INFO(TAG_BLE, "LINK_READY emitted");
        }
    }
}

bool isLinkReadyEmitted() { return linkReadyEmitted; }

void resetLinkReadyForTest() { linkReadyEmitted = false; }

bool trySetLinkReadyForTest() {
    if (!linkReadyEmitted) {
        linkReadyEmitted = true;
        return true;
    }
    return false;
}

bool isPingPayload(const std::string& value) { return value == cfg::BLE_PAYLOAD_PING; }

}  // namespace bleConnectivity
