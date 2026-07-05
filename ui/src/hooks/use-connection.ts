import { useState } from 'react';
import { Device, ConnectionPhase } from '@/types/device';
import * as connectionManager from '@/services/connection-manager';

export function useConnection() {
  const [phase, setPhase] = useState<ConnectionPhase>('idle');
  const [linkDeviceId, setLinkDeviceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const connect = async (
    device: Device,
    mode: 'STA' | 'AP' | 'HOTSPOT',
    ssid?: string,
    password?: string,
  ) => {
    setError(null);
    setLinkDeviceId(device.id);
    try {
      await connectionManager.connect(device, mode, ssid, password, (newPhase, newError) => {
        setPhase(newPhase);
        if (newError) {
          setError(newError);
        }
        if (newPhase === 'error') {
          setLinkDeviceId(null);
        }
      });
      setPhase('idle');
      setLinkDeviceId(null);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Connection failed';
      setError(errorMessage);
      setPhase('error');
      setLinkDeviceId(null);
      throw err;
    }
  };

  const disconnect = async (deviceId: string) => {
    try {
      await connectionManager.disconnect(deviceId);
      setPhase('idle');
      setLinkDeviceId(null);
      setError(null);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Disconnect failed';
      setError(errorMessage);
    }
  };

  const clearLink = () => {
    setPhase('idle');
    setLinkDeviceId(null);
  };

  const isLinkActive = (deviceId: string) =>
    linkDeviceId === deviceId && phase !== 'idle' && phase !== 'error';

  return { phase, linkDeviceId, error, connect, disconnect, clearLink, isLinkActive };
}
