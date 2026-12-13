#pragma once

#include <stdint.h>

#include "Config.h"

// Core-1 photo capture pipeline.
//
// Every capture attempt is funnelled through a single dedicated FreeRTOS task
// pinned to Core 1. Camera + SD work must NOT run on the NimBLE host task (its
// stack is 8 KB and already carries ~1 KB of logger frames), and it must not run
// inline on loopTask either, which has HTTP to serve. Routing everything through
// one task is also what makes "capture attempts are serialised" structural
// rather than a convention.
//
// State ownership: the in-flight / queued / blocked latches and the last-result
// pair live inside CaptureService.cpp. Nothing outside reads them directly.
namespace capture {

// Create the done semaphore and spawn the pinned Core-1 worker. Call once from
// setup(), before anything can request a capture.
void startTask();

// Post one capture to the Core-1 task. When `waitForDone` is true, block until
// the attempt finishes (wake path / Wokwi ordering) for at most `maxWaitMs`.
// Returns false if the task is missing, the SD card is shared with a USB host,
// or a capture is already in flight.
bool request(bool waitForDone, uint32_t maxWaitMs = cfg::CAPTURE_WAIT_TIMEOUT_MS);

// Queue a capture for the next loop() tick. Used by the BLE CAPTURE opcode,
// which arrives on the NimBLE host task and must not post radio/SD work itself.
void queue();

// Drain a queued request. Called once per loop() tick.
void processPending();

bool isInFlight();
bool isQueued();

// Result of the most recent Core-1 attempt. Only the `POST /capture` handler
// consumes these — BLE learns the outcome via bleConnectivity::notifyPhotoResult
// from inside the worker.
bool lastOk();
uint32_t lastId();
// Capture instant of that attempt, UTC epoch seconds — the SAME value written
// into the JPEG's EXIF — or 0 when the photo is undated (clock unknown at
// capture). Never set without the EXIF, so it always agrees with the file.
uint32_t lastTakenAt();
void resetLastResult();

// Number of capture attempts that have RUN TO COMPLETION since boot.
//
// Exists so a caller that started an attempt can tell that attempt's result from
// a later one's. `lastOk()`/`lastId()` describe whichever attempt finished most
// recently, so a button press landing between an HTTP capture finishing and its
// deferred response being resolved would otherwise hand the HTTP client the
// button's photo id.
uint32_t completedAttempts();

// Bounded, watchdog-fed wait for an in-flight capture. Used before deep sleep so
// power is never yanked mid SD write (torn photo file / FAT corruption).
void waitForIdle();
// Atomically reject new requests and drain capture + preview + held frame.
bool closeAndDrain(uint32_t timeoutMs = 15000);

// Blocking single capture — the Wokwi diverged loop and the button wake path.
void captureBlocking();

// Camera gate handed to usbMsc::setCameraGateCallbacks() as function pointers.
// `pauseForMsc` blocks new captures then waits out any in-flight one, so a USB
// host never sees a half-written photo.
void pauseForMsc();
void resumeAfterMsc();

}  // namespace capture
