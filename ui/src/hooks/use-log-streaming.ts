import { useCallback, useEffect, useRef, useState } from 'react';
import type { Subscription } from 'react-native-ble-plx';
import { Device } from '@/types/device';
import * as ble from '@/services/ble';
import { clientFor } from '@/services/baby-control-client';
import { connectionModeOf, isWifiMode } from '@/utils/device-helpers';
import { BLE_MTU_MIN_STREAMING } from '@/constants/ble';
import { useLogsStore } from '@/stores/logs-store';

// Render cadence (ui_spec decision #4): notifications land in a ref and are
// flushed into React state on an interval, so a fast stream costs one render per
// window rather than one per line.
const FLUSH_INTERVAL_MS = 50;

// Backpressure (decision #4d): if the producer outruns the flush window, drop
// the oldest half of the unflushed batch rather than growing without bound.
const PENDING_HIGH_WATER = 200;

export type UseLogStreaming = {
  streaming: boolean;
  error: string | null;
  start: () => void;
  stop: () => void;
};

/**
 * Drives the BLE Log Stream for one device: START/STOP opcodes, the notification
 * subscription, the batched flush into the store, and the teardown pinned in
 * ui_spec §3 #6 — unsubscribe, best-effort STOP, clear buffer.
 *
 * The collected lines live in `logs-store`, not here. `SettingsScreen` unmounts
 * the logs section on navigation, which used to take the buffer with it; the
 * rail feed has to outlive the screen that turned streaming on. The batching in
 * front of the store stays — appending per notification would re-render every
 * subscriber far faster than anything can paint.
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
  const [error, setError] = useState<string | null>(null);
  const appendLines = useLogsStore((state) => state.append);
  const clearLines = useLogsStore((state) => state.clear);
  const setStreamingDevice = useLogsStore((state) => state.setStreaming);
  const markCapped = useLogsStore.setState;

  const pendingRef = useRef<string[]>([]);
  const subRef = useRef<{ remove: () => void } | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Generation counter that invalidates any `start()` still awaiting its START
  // write. Without it, a `stop()` or teardown landing inside that await window
  // finds `subRef.current === null`, tears down nothing, and then lets the
  // in-flight start install a subscription + interval nothing ever clears.
  const startTokenRef = useRef(0);
  const refusalRef = useRef<Subscription | null>(null);

  const deviceId = device.id;
  const paired = device.paired;
  const onWifi = isWifiMode(connectionModeOf(device));

  // Shared by both transport arms. Backpressure lives here rather than in each
  // arm: it is about render cost, not about how the line arrived.
  const pushLine = useCallback(
    (line: string) => {
      const pending = pendingRef.current;
      pending.push(line);
      if (pending.length > PENDING_HIGH_WATER) {
        // Dropped before the store ever sees them, so the store's own eviction
        // latch cannot notice — say so here instead.
        pendingRef.current = pending.slice(Math.floor(pending.length / 2));
        markCapped({ capped: true });
      }
    },
    [markCapped],
  );

  const flushNow = useCallback(() => {
    const pending = pendingRef.current;
    if (pending.length === 0) {
      return;
    }
    pendingRef.current = [];
    // The store owns the retention window and its own `capped` latch.
    appendLines(pending);
  }, [appendLines]);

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

    // Wi-Fi arm. Nothing to negotiate: the SSE log feed is opted into with a
    // query parameter at connect, so there is no START opcode, no MTU floor and
    // therefore no LOG_REFUSED_MTU to watch for (contracts/http/openapi.yaml
    // states there is no HTTP parity for Log Control). Batching and backpressure
    // below are shared — they are about render cost, not transport.
    if (onWifi) {
      if (device.ip == null) {
        // No address means the stream can never open, and the client's SSE arm
        // returns silently in that case — so claiming "streaming" here would
        // show a live feed that can never receive a line.
        setError('device has no address yet');
        return;
      }
      startTokenRef.current += 1;
      const off = clientFor({ id: deviceId, ip: device.ip, onWifi }).on('log_stream', pushLine);
      subRef.current = { remove: off };
      flushTimerRef.current = setInterval(flushNow, FLUSH_INTERVAL_MS);
      setStreaming(true);
      setStreamingDevice(deviceId);
      return;
    }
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
      subRef.current = ble.subscribeLogStream(deviceId, pushLine);
      flushTimerRef.current = setInterval(flushNow, FLUSH_INTERVAL_MS);
      setStreaming(true);
      // What puts the log entry in the nav rail.
      setStreamingDevice(deviceId);
    } catch (err) {
      if (startTokenRef.current !== token) {
        // Already torn down or superseded; do not clobber the newer state.
        return;
      }
      teardown();
      setStreaming(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [device, deviceId, onWifi, flushNow, pushLine, setStreamingDevice, teardown]);

  const stop = useCallback(async () => {
    setStreaming(false);
    setStreamingDevice(null);
    const wasStreaming = subRef.current !== null;
    teardown();
    if (!wasStreaming || onWifi) {
      // Over Wi-Fi the unsubscribe IS the stop: dropping the last `log_stream`
      // listener closes the stream, and the device releases the shared log ring
      // when its last listener goes away. There is no opcode to send.
      return;
    }
    try {
      await ble.stopLogStreaming(deviceId);
    } catch {
      // Best-effort STOP — the link may already be down.
    }
    // Stop only halts new data; the collected lines stay until disconnect, so
    // what was captured is still readable (and exportable) afterwards.
  }, [deviceId, onWifi, setStreamingDevice, teardown]);

  // Shared exit path for device-id swap, unmount, and unpair: unsubscribe,
  // best-effort STOP, then clear render state (ui_spec §3 #6).
  const resetSession = useCallback(() => {
    const wasStreaming = subRef.current !== null;
    teardown();
    // Best-effort STOP only makes sense on a Bluetooth link; over Wi-Fi the
    // unsubscribe in teardown() is the stop, and writing an opcode to a device
    // that has no BLE stack up would just log a failure.
    if (wasStreaming && !onWifi) {
      ble.stopLogStreaming(deviceId).catch(() => {});
    }
    setStreaming(false);
    setStreamingDevice(null);
    clearLines();
    setError(null);
  }, [clearLines, deviceId, onWifi, setStreamingDevice, teardown]);

  // Settle the CURRENT device before `deviceId` changes, and on unmount. The
  // cleanup closes over the `deviceId` of the render that installed it, so the
  // STOP opcode always reaches the device the subscription belonged to.
  useEffect(() => () => resetSession(), [deviceId, onWifi, resetSession]);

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
    error,
    start: start as () => void,
    stop: stop as () => void,
  };
}
