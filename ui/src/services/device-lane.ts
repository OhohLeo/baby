/**
 * The device's single lane, as one tiny module.
 *
 * The ESP32 serves ONE connection at a time from `WebServer::handleClient` on
 * `loopTask`, and its bounded wait for an in-progress preview stalls every
 * other TCP request while it runs. So anything the user asked for — a capture,
 * a settings write — must be able to say "wait" to the background filler.
 *
 * It lives apart from `photo-sync` for an unglamorous but load-bearing reason:
 * the capture path needs `hold()`, and importing the engine to get it would
 * drag the index store, MMKV and both disk caches into the module graph of
 * every screen that can take a photo. A dozen lines here keeps that graph
 * honest, and puts the constraint somewhere a future background job can find
 * it without importing the photo library.
 */

let held = 0;
const listeners = new Set<() => void>();

/**
 * Claim the lane. Call the returned function when done — idempotent, so a
 * `finally` that also runs on the error path is safe.
 */
export function hold(): () => void {
  held += 1;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    held -= 1;
    listeners.forEach((listener) => {
      listener();
    });
  };
}

export function isHeld(): boolean {
  return held > 0;
}

/** Notified when the lane is released, so a paused queue can resume. */
export function subscribeLane(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

/**
 * Test seam: drop any leaked holds between cases.
 *
 * Deliberately does NOT clear the listeners. The sync engine subscribes once at
 * module load, so clearing here would silently unsubscribe it for the rest of
 * the run — the queue would then never resume after a hold, which is exactly
 * the behaviour a test using this is trying to check.
 */
export function resetLane(): void {
  held = 0;
}
