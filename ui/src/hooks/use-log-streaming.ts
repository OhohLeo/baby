import { useCallback, useEffect, useRef, useState } from 'react';
import type { Subscription } from 'react-native-ble-plx';
import { Device } from '@/types/device';
import * as ble from '@/services/ble';
import { BLE_MTU_MIN_STREAMING } from '@/constants/ble';

// Render cadence (ui_spec decision #4): notifications land in a ref and are
// flushed into React state on an interval, so a fast stream costs one render per
// window rather than one per line.
const FLUSH_INTERVAL_MS = 50;

// Max retained lines, FIFO-evicted (decision #4b).
const MAX_LINES = 1000;

// Backpressure (decision #4d): if the producer outruns the flush window, drop
// the oldest half of the unflushed batch rather than growing without bound.
const PENDING_HIGH_WATER = 200;

export type UseLogStreaming = {
  streaming: boolean;
  lines: string[];
  capped: boolean;
  error: string | null;
  start: () => void;
  stop: () => void;
};

/**
 * Drives the BLE Log Stream for one device: START/STOP opcodes, the notification
 * subscription, the batched flush into render state, and the teardown pinned in
 * ui_spec §3 #6 — unsubscribe, best-effort STOP, clear buffer.
 *
 * Teardown runs on all three exits, not just one:
 *   - `device.id` changes (the caller swapped the selected device out from under
 *     a still-mounted section) — the subscription and the STOP opcode belong to
 *     the PREVIOUS device, so both must be settled before the new id takes over;
 *   - the section unmounts, which is what actually happens on unpair since
 *     SettingsScreen gates the section on `device.paired`;
 *   - `paired` flips false while still mounted (belt-and-braces for callers that
 *     do not gate rendering on it).
 */
export function useLogStreaming(device: Device): UseLogStreaming {
  const [streaming, setStreaming] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [capped, setCapped] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pendingRef = useRef<string[]>([]);
  const subRef = useRef<Subscription | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Generation counter that invalidates any `start()` still awaiting its START
  // write. Without it, a `stop()` or teardown landing inside that await window
  // finds `subRef.current === null`, tears down nothing, and then lets the
  // in-flight start install a subscription + interval nothing ever clears.
  const startTokenRef = useRef(0);
  const refusalRef = useRef<Subscription | null>(null);

  const deviceId = device.id;
  const paired = device.paired;

  const flushNow = useCallback(() => {
    const pending = pendingRef.current;
    if (pending.length === 0) {
      return;
    }
    pendingRef.current = [];
    setLines((prev) => {
      const next = prev.concat(pending);
      if (next.length <= MAX_LINES) {
        return next;
      }
      setCapped(true);
      return next.slice(next.length - MAX_LINES);
    });
  }, []);

  const teardown = useCallback(() => {
    startTokenRef.current += 1;
    if (flushTimerRef.current !== null) {
      clearInterval(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    subRef.current?.remove();
    subRef.current = null;
    refusalRef.current?.remove();
    refusalRef.current = null;
    pendingRef.current = [];
  }, []);

  const start = useCallback(async () => {
    if (subRef.current !== null) {
      return;
    }
    setError(null);
    // Claim this attempt. A concurrent start(), a stop(), or any teardown bumps
    // the counter and strands whichever attempt is older.
    startTokenRef.current += 1;
    const token = startTokenRef.current;
    // Watch for the device rejecting START over the MTU floor before writing
    // the opcode, so the refusal cannot land before we are listening. Without
    // this the switch sticks on "Streaming" over an empty view forever.
    refusalRef.current?.remove();
    refusalRef.current = ble.subscribeLogStartRefused(deviceId, (negotiatedMtu) => {
      if (startTokenRef.current !== token) {
        return;
      }
      teardown();
      setStreaming(false);
      setError(
        `device refused log streaming: negotiated MTU ${negotiatedMtu} is below the ${BLE_MTU_MIN_STREAMING}-byte minimum`,
      );
    });
    try {
      await ble.startLogStreaming(deviceId);
      if (startTokenRef.current !== token) {
        // Superseded while the opcode write was in flight — the winner (or the
        // teardown that cancelled us) owns the subscription now. The START we
        // just wrote still reached the device though, and the teardown's own
        // STOP ran before it: undo it here or the peripheral streams on with
        // nobody subscribed.
        if (subRef.current === null) {
          ble.stopLogStreaming(deviceId).catch(() => {});
        }
        return;
      }
      subRef.current = ble.subscribeLogStream(deviceId, (line) => {
        const pending = pendingRef.current;
        pending.push(line);
        if (pending.length > PENDING_HIGH_WATER) {
          pendingRef.current = pending.slice(Math.floor(pending.length / 2));
          setCapped(true);
        }
      });
      flushTimerRef.current = setInterval(flushNow, FLUSH_INTERVAL_MS);
      setStreaming(true);
    } catch (err) {
      if (startTokenRef.current !== token) {
        // Already torn down or superseded; do not clobber the newer state.
        return;
      }
      teardown();
      setStreaming(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [deviceId, flushNow, teardown]);

  const stop = useCallback(async () => {
    setStreaming(false);
    const wasStreaming = subRef.current !== null;
    teardown();
    if (!wasStreaming) {
      return;
    }
    try {
      await ble.stopLogStreaming(deviceId);
    } catch {
      // Best-effort STOP — the link may already be down.
    }
    // Stop only halts new data; the collected lines stay until disconnect.
  }, [deviceId, teardown]);

  // Shared exit path for device-id swap, unmount, and unpair: unsubscribe,
  // best-effort STOP, then clear render state (ui_spec §3 #6).
  const resetSession = useCallback(() => {
    const wasStreaming = subRef.current !== null;
    teardown();
    if (wasStreaming) {
      ble.stopLogStreaming(deviceId).catch(() => {});
    }
    setStreaming(false);
    setLines([]);
    setCapped(false);
    setError(null);
  }, [deviceId, teardown]);

  // Settle the CURRENT device before `deviceId` changes, and on unmount. The
  // cleanup closes over the `deviceId` of the render that installed it, so the
  // STOP opcode always reaches the device the subscription belonged to.
  useEffect(() => () => resetSession(), [deviceId, resetSession]);

  // Teardown on unpair (ui_spec §3 #6) for callers that keep the section mounted
  // across the transition. Skipped on the first render of an already-unpaired
  // device — there is nothing to tear down and no reason to write an opcode to a
  // dead link.
  const wasPairedRef = useRef(paired);
  useEffect(() => {
    const wasPaired = wasPairedRef.current;
    wasPairedRef.current = paired;
    if (paired || !wasPaired) {
      return;
    }
    resetSession();
  }, [deviceId, paired, resetSession]);

  return {
    streaming,
    lines,
    capped,
    error,
    start: start as () => void,
    stop: stop as () => void,
  };
}
