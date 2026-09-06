/**
 * The device's single lane, as one tiny module.
 *
 * The ESP32 serves ONE connection at a time from `WebServer::handleClient` on
 * `loopTask`, and its bounded wait for an in-progress preview stalls every
 * other TCP request while it runs. So anything the user asked for — a capture,
 * a settings write — must be able to say "wait" to the background filler.
 *
 * It lives apart from `photo-sync` because the constraint is not photo sync's:
 * it belongs to the device's HTTP surface, and the next thing that has to claim
 * the lane — a settings write, a status poll — has no business importing the
 * photo library to do it.
 *
 * Note what this does NOT give you: precedence is opt-in. A request that never
 * calls `hold()` still queues behind a background download. Today only the
 * capture path claims the lane; moving the claim into the HTTP client would
 * make it a property of the request rather than of the caller's memory, and is
 * the right next move if a second user-initiated request appears.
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
