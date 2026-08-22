import React, { createContext, useContext } from 'react';
import type { Device } from '@/types/device';
import { useLogStreaming } from '@/hooks/use-log-streaming';

type LogStreamingValue = {
  streaming: boolean;
  error: string | null;
  start: () => void;
  stop: () => void;
};

/** No device selected: the switch is inert rather than absent. */
const IDLE: LogStreamingValue = {
  streaming: false,
  error: null,
  start: () => {},
  stop: () => {},
};

const LogStreamingContext = createContext<LogStreamingValue>(IDLE);

/**
 * Controls for the one live log-streaming session.
 *
 * Consumed by the Settings switch, which is the ONLY place streaming can be
 * turned on or off. The Logs page reads `logs-store` directly and never touches
 * this.
 */
export function useLogStreamingControls(): LogStreamingValue {
  return useContext(LogStreamingContext);
}

const ActiveSession: React.FC<{ device: Device; children: React.ReactNode }> = ({
  device,
  children,
}) => {
  const value = useLogStreaming(device);
  return <LogStreamingContext.Provider value={value}>{children}</LogStreamingContext.Provider>;
};

/**
 * Owns the BLE log-streaming session, mounted by `AppShell` ABOVE the router.
 *
 * It has to live here rather than inside the Settings section that shows the
 * switch. `useLogStreaming` tears the session down when it unmounts —
 * unsubscribe, STOP opcode, clear the buffer — which is correct for a device
 * swap or an unpair, but the logs are a routed page now: walking from Settings
 * to Logs unmounted the section and so wiped the very buffer the user had
 * navigated over to read, and silently stopped the stream on the way. Mounted
 * above `Slot`, the session spans every route and only ends when the device
 * does.
 */
export const LogStreamingProvider: React.FC<{
  device: Device | null;
  children: React.ReactNode;
}> = ({ device, children }) => {
  if (device === null) {
    return <LogStreamingContext.Provider value={IDLE}>{children}</LogStreamingContext.Provider>;
  }
  return <ActiveSession device={device}>{children}</ActiveSession>;
};
