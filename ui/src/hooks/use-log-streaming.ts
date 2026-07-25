import { useCallback, useEffect, useRef, useState } from 'react';
import type { Subscription } from 'react-native-ble-plx';
import { Device } from '@/types/device';
import * as ble from '@/services/ble';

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
 * ui_spec §3 #6 — unsubscribe, best-effort STOP, clear buffer — which runs when
 * the device's `paired` flag flips false (i.e. when `DevicesList.handleDisconnect`
 * disconnects it) or when the section unmounts.
 */
export function useLogStreaming(device: Device): UseLogStreaming {
  const [streaming, setStreaming] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [capped, setCapped] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pendingRef = useRef<string[]>([]);
  const subRef = useRef<Subscription | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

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
    if (flushTimerRef.current !== null) {
      clearInterval(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    subRef.current?.remove();
    subRef.current = null;
    pendingRef.current = [];
  }, []);

  const start = useCallback(async () => {
    if (subRef.current !== null) {
      return;
    }
    setError(null);
    try {
      await ble.startLogStreaming(deviceId);
      subRef.current = ble.subscribeLogStream(deviceId, (line) => {
        const pending = pendingRef.current;
        pending.push(line);
        if (pending.length > PENDING_HIGH_WATER) {
          pendingRef.current = pending.slice(pending.length / 2);
          setCapped(true);
        }
      });
      flushTimerRef.current = setInterval(flushNow, FLUSH_INTERVAL_MS);
      setStreaming(true);
    } catch (err) {
      teardown();
      setStreaming(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [deviceId, flushNow, teardown]);

  const stop = useCallback(async () => {
    setStreaming(false);
    teardown();
    try {
      await ble.stopLogStreaming(deviceId);
    } catch {
      // Best-effort STOP — the link may already be down.
    }
    // Stop only halts new data; the collected lines stay until disconnect.
  }, [deviceId, teardown]);

  // Teardown on unpair (ui_spec §3 #6): unsubscribe, best-effort STOP, clear the
  // buffer. Skipped on the first render of an already-unpaired device — there is
  // nothing to tear down and no reason to write an opcode to a dead link.
  const wasPairedRef = useRef(paired);
  useEffect(() => {
    const wasPaired = wasPairedRef.current;
    wasPairedRef.current = paired;
    if (paired || !wasPaired) {
      return;
    }
    const wasStreaming = subRef.current !== null;
    teardown();
    if (wasStreaming) {
      ble.stopLogStreaming(deviceId).catch(() => {});
    }
    setStreaming(false);
    setLines([]);
    setCapped(false);
    setError(null);
  }, [deviceId, paired, teardown]);

  useEffect(() => teardown, [teardown]);

  return {
    streaming,
    lines,
    capped,
    error,
    start: start as () => void,
    stop: stop as () => void,
  };
}
