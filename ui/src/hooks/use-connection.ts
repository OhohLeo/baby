import { useState } from 'react';
import { Device, ConnectionPhase } from '@/types/device';
import * as connectionManager from '@/services/connection-manager';

export function useConnection() {
  const [phase, setPhase] = useState<ConnectionPhase>('idle');
  const [error, setError] = useState<string | null>(null);

  const connect = async (
    device: Device,
    mode: 'STA' | 'AP' | 'HOTSPOT',
    ssid?: string,
    password?: string,
  ) => {
    setError(null);
    try {
      await connectionManager.connect(device, mode, ssid, password, (newPhase, newError) => {
        setPhase(newPhase);
        if (newError) {
          setError(newError);
        }
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Connection failed';
      setError(errorMessage);
      setPhase('error');
    }
  };

  const disconnect = async (deviceId: string) => {
    try {
      await connectionManager.disconnect(deviceId);
      setPhase('idle');
      setError(null);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Disconnect failed';
      setError(errorMessage);
    }
  };

  return { phase, error, connect, disconnect };
}
