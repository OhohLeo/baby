export const BLE_UUIDS = {
  BABY_CONTROL_SERVICE: 'a1b2c3d4-1234-5678-9abc-def012345678',
  COMMAND_CHARACTERISTIC: 'a1b2c3d4-1234-5678-9abc-def012345679',
  STATUS_CHARACTERISTIC: 'a1b2c3d4-1234-5678-9abc-def01234567a',
  DEVICE_INFO_SERVICE: '0000180a-0000-1000-8000-00805f9b34fb',
  FIRMWARE_REVISION_CHARACTERISTIC: '00002a26-0000-1000-8000-00805f9b34fb',
};

export const BLE_DEVICE_NAME_PREFIX = 'baby';

// SoftAP credentials — must match the firmware's cfg::SOFTAP_SSID / SOFTAP_PASSWORD.
export const SOFTAP_SSID = 'baby';
export const SOFTAP_PASSWORD = 'babypassword';

export const BLE_COMMANDS = {
  PROV: (ssid: string, password: string) => `PROV:${ssid},${password}`,
  START_SOFTAP: 'START_SOFTAP',
  HOTSPOT: (ssid: string, password: string) => `HOTSPOT:${ssid},${password}`,
  TRANSFER_COMPLETE: 'TRANSFER_COMPLETE',
};

export const BLE_PAYLOAD_TOKENS = {
  LINK_READY: 'LINK_READY',
  PING: 'PING',
  PONG: 'PONG',
} as const;

export const BLE_FIRMWARE_REVISION_E2E = 'baby-fw-1.0.0';
