import { test, expect, Page } from '@playwright/test';

// Opens the Devices sheet and waits until it is actually mounted (see
// device-connectivity.spec.ts for the rationale behind the retried open).
async function openDevicesSheet(page: Page) {
  await expect(async () => {
    await page.getByLabel('Open devices').click();
    await expect(page.getByLabel('Add device')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
}

// The sheet opens in "Your devices" (list) view; switch to the "Add new
// devices" view where the Wi-Fi/Bluetooth segments live.
async function openAddView(page: Page) {
  await openDevicesSheet(page);
  await page.getByLabel('Add device').click();
  await expect(page.getByLabel('Wi-Fi')).toBeVisible({ timeout: 5000 });
}

// Installs a stub `navigator.bluetooth.requestDevice` BEFORE the Expo web bundle
// hydrates, so `services/ble.ts`'s `hasWebBluetooth()` returns true and the
// Bluetooth scan flow calls our fake picker instead of the browser's.
//
// The stub imitates Chrome's native device chooser: it resolves immediately
// with a fake `baby-001` device exposing the two GATT services the app
// requires. No real BLE hardware is needed.
async function installWebBluetoothStub(page: Page) {
  await page.addInitScript(() => {
    const SERVICE = 'a1b2c3d4-1234-5678-9abc-def012345678';
    const DEVICE_INFO = '0000180a-0000-1000-8000-00805f9b34fb';
    const FIRMWARE = '00002a26-0000-1000-8000-00805f9b34fb';
    const COMMAND = 'a1b2c3d4-1234-5678-9abc-def012345679';
    const STATUS = 'a1b2c3d4-1234-5678-9abc-def01234567a';

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const mkChar = (uuid: string, value?: Uint8Array) => {
      const listeners: ((ev: Event) => void)[] = [];
      let dataview: DataView | undefined = value ? new DataView(value.buffer) : undefined;
      const self = {
        uuid,
        properties: {
          broadcast: false,
          read: true,
          writeWithoutResponse: false,
          write: true,
          notify: true,
          indicate: false,
        },
        get value() {
          return dataview;
        },
        readValue: async () => {
          if (!dataview) throw new Error('no value');
          return new DataView(dataview.buffer);
        },
        writeValue: async () => {},
        writeValueWithResponse: async (v: ArrayBuffer | ArrayBufferView) => {
          const ab =
            v instanceof ArrayBuffer
              ? v
              : v.buffer.slice(
                  (v as ArrayBufferView).byteOffset,
                  (v as ArrayBufferView).byteOffset + (v as ArrayBufferView).byteLength,
                );
          dataview = new DataView(ab);
        },
        startNotifications: async () => self,
        stopNotifications: async () => self,
        addEventListener: (_t: string, l: (ev: Event) => void) => listeners.push(l),
        removeEventListener: (_t: string, l: (ev: Event) => void) => {
          const i = listeners.indexOf(l);
          if (i >= 0) listeners.splice(i, 1);
        },
        __emit: (payload: string) => {
          const bytes = encoder.encode(payload);
          dataview = new DataView(bytes.buffer);
          for (const l of listeners) l({ target: self } as unknown as Event);
        },
      };
      return self;
    };

    const fwChar = mkChar(FIRMWARE, encoder.encode('baby-fw-1.0.0'));
    const cmdChar = mkChar(COMMAND);
    const statusChar = mkChar(STATUS);

    const server = {
      device: { id: 'baby-001', name: 'baby-001' },
      connected: true,
      connect: async () => server,
      disconnect: () => {},
      getPrimaryService: async (name: string) => ({
        uuid: name,
        isPrimary: true,
        device: server.device,
        getCharacteristic: async (c: string) => {
          if (c === FIRMWARE) return fwChar;
          if (c === COMMAND) return cmdChar;
          if (c === STATUS) return statusChar;
          throw new Error('unknown char ' + c);
        },
      }),
    };

    const btDevice = { id: 'baby-001', name: 'baby-001', gatt: server };

    (navigator as any).bluetooth = {
      requestDevice: async () => btDevice,
    };
    // Silence TS noise for the stub-only fields used internally.
    void decoder;
  });
}

test.describe('Device Connectivity — Web Bluetooth', () => {
  test.beforeEach(async ({ page }) => {
    await installWebBluetoothStub(page);
    await page.goto('/');
    await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({ timeout: 15000 });
  });

  test('Bluetooth tab is offered on the web app', async ({ page }) => {
    await openAddView(page);
    await expect(page.getByLabel('Bluetooth')).toBeVisible();
  });

  test('selecting Bluetooth and triggering the picker adds the device', async ({ page }) => {
    await openAddView(page);
    // The Bluetooth tab reveals the scan header; since Web Bluetooth has no
    // continuous scan, "scanning" begins (startScan → requestDevice resolves
    // immediately) and the device appears in the "Add new devices" list with
    // an Add affordance.
    await page.getByLabel('Bluetooth').click();
    // The picker resolves synchronously; the found device row has an Add button.
    await expect(page.getByRole('button', { name: 'Add' }).first()).toBeVisible({ timeout: 5000 });
    await page.getByRole('button', { name: 'Add' }).first().click();
    // After adding, the sheet closes and the device shows up under "Your devices".
    await expect(page.getByText('baby-001').first()).toBeVisible({ timeout: 5000 });
  });
});
