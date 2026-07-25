// Minimal Web Bluetooth API types. lib.dom.d.ts in this TS release does not ship
// Web Bluetooth; rather than add a new dependency (@types/web-bluetooth), we
// declare the subset used by services/ble.ts.
//
// Spec: https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API

export interface BluetoothCharacteristicProperties {
  readonly broadcast: boolean;
  readonly read: boolean;
  readonly writeWithoutResponse: boolean;
  readonly write: boolean;
  readonly notify: boolean;
  readonly indicate: boolean;
}

export interface BluetoothRemoteGATTDescriptor {
  readonly characteristic: BluetoothRemoteGATTCharacteristic;
  readonly uuid: string;
  readonly value?: DataView;
  readValue(): Promise<DataView>;
  writeValue(value: ArrayBuffer | ArrayBufferView): Promise<void>;
}

export interface BluetoothRemoteGATTCharacteristic extends EventTarget {
  readonly service: BluetoothRemoteGATTService;
  readonly uuid: string;
  readonly value?: DataView;
  readonly properties: BluetoothCharacteristicProperties;
  readValue(): Promise<DataView>;
  writeValue(value: ArrayBuffer | ArrayBufferView): Promise<void>;
  writeValueWithResponse(value: ArrayBuffer | ArrayBufferView): Promise<void>;
  writeValueWithoutResponse?(value: ArrayBuffer | ArrayBufferView): Promise<void>;
  startNotifications(): Promise<BluetoothRemoteGATTCharacteristic>;
  stopNotifications(): Promise<BluetoothRemoteGATTCharacteristic>;
  addEventListener(
    type: 'characteristicvaluechanged',
    listener: (this: this, ev: Event) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: 'characteristicvaluechanged',
    listener: (this: this, ev: Event) => unknown,
    options?: boolean | EventListenerOptions,
  ): void;
  getDescriptors?(uuid?: string): Promise<BluetoothRemoteGATTDescriptor[]>;
}

export interface BluetoothRemoteGATTService {
  readonly device: BluetoothDevice;
  readonly uuid: string;
  readonly isPrimary: boolean;
  getCharacteristic(uuid?: string): Promise<BluetoothRemoteGATTCharacteristic>;
  getCharacteristics?(uuid?: string): Promise<BluetoothRemoteGATTCharacteristic[]>;
}

export interface BluetoothRemoteGATTServer {
  readonly device: BluetoothDevice;
  readonly connected: boolean;
  connect(): Promise<BluetoothRemoteGATTServer>;
  disconnect(): void;
  getPrimaryService(name: string): Promise<BluetoothRemoteGATTService>;
  getPrimaryServices?(name?: string): Promise<BluetoothRemoteGATTService[]>;
}

export interface BluetoothDevice extends EventTarget {
  readonly id: string;
  readonly name?: string;
  readonly gatt?: BluetoothRemoteGATTServer;
  /** Revoke this origin's permission for the device, so `getDevices()` drops it. Chrome 101+. */
  forget?(): Promise<void>;
  addEventListener(
    type: 'gattserverdisconnected',
    listener: (this: this, ev: Event) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: 'gattserverdisconnected',
    listener: (this: this, ev: Event) => unknown,
    options?: boolean | EventListenerOptions,
  ): void;
}

export interface RequestDeviceOptions {
  filters?: { namePrefix?: string; name?: string; services?: string[] }[];
  optionalServices?: string[];
  acceptAllDevices?: boolean;
}

export interface Bluetooth extends EventTarget {
  getAvailability?(): Promise<boolean>;
  requestDevice(options?: RequestDeviceOptions): Promise<BluetoothDevice>;
  /** Previously permitted devices for this origin (no chooser). Chrome 85+. */
  getDevices?(): Promise<BluetoothDevice[]>;
}

declare global {
  interface Navigator {
    readonly bluetooth?: Bluetooth;
  }
}
