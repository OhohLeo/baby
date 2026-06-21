export type Transport = 'bluetooth' | 'wifi';

export type ConnectionPhase = 'idle' | 'detecting' | 'wifi' | 'done' | 'error';

export interface Device {
  id: string;
  name: string;
  transport: Transport;
  connected: boolean;
  mac?: string;
  rssi?: number;
  ip?: string;
  ssid?: string;
}

export interface LinkState {
  deviceId: string | null;
  phase: ConnectionPhase;
  error?: string;
}

export interface DeviceStatus {
  mode: 'STA' | 'AP' | 'HOTSPOT' | 'IDLE';
  ip?: string;
  ssid?: string;
  rssi?: number;
  storage_free: number;
}

export interface UploadResult {
  filename: string;
  size: number;
  success: boolean;
}
