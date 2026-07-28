import { test, expect, Page } from '@playwright/test';
import { bluetoothTab, openAddView } from './helpers/devices-sheet';

/**
 * Installs a stub `navigator.bluetooth` BEFORE the Expo web bundle hydrates, so
 * `services/ble.ts`'s `hasWebBluetooth()` returns true and the Bluetooth scan
 * calls our fake chooser instead of the browser's.
 *
 * The stub imitates Chrome's native device chooser: `requestDevice` resolves
 * with a fake `baby-001` peripheral exposing the GATT services the app talks to
 * (Baby Control + Device Information). No real BLE hardware is needed.
 *
 * `cancelFirstPick` makes the first `requestDevice` reject with `NotFoundError`,
 * which is exactly what Chrome throws when the user closes the chooser without
 * picking anything — the app must treat that as an empty scan, not an error.
 *
 * The UUIDs are duplicated from `src/constants/ble.ts`; `addInitScript` runs in
 * the page, so it cannot import from the app bundle.
 */
async function installWebBluetoothStub(page: Page, { cancelFirstPick = false } = {}) {
  await page.addInitScript(
    ({ cancelFirstPick }: { cancelFirstPick: boolean }) => {
      const SERVICE = 'a1b2c3d4-1234-5678-9abc-def012345678';
      const DEVICE_INFO = '0000180a-0000-1000-8000-00805f9b34fb';
      const FIRMWARE = '00002a26-0000-1000-8000-00805f9b34fb';
      const COMMAND = 'a1b2c3d4-1234-5678-9abc-def012345679';
      const STATUS = 'a1b2c3d4-1234-5678-9abc-def01234567a';
      const LOG_CONTROL = 'a1b2c3d4-1234-5678-9abc-def01234567b';
      const LOG_STREAM = 'a1b2c3d4-1234-5678-9abc-def01234567c';

      const encoder = new TextEncoder();

      const mkChar = (uuid: string, value?: Uint8Array) => {
        const listeners: ((ev: Event) => void)[] = [];
        let dataview: DataView | undefined = value ? new DataView(value.buffer) : undefined;
        const self = {
          uuid,
          properties: {
            broadcast: false,
            read: true,
            writeWithoutResponse: true,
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

      // Every characteristic the app may reach for. Missing ones used to throw,
      // which surfaced as a spurious "connection failed" once the per-device BLE
      // session mounted after an add.
      const chars: Record<string, ReturnType<typeof mkChar>> = {
        [FIRMWARE]: mkChar(FIRMWARE, encoder.encode('baby-fw-1.0.0')),
        [COMMAND]: mkChar(COMMAND),
        [STATUS]: mkChar(STATUS),
        [LOG_CONTROL]: mkChar(LOG_CONTROL),
        [LOG_STREAM]: mkChar(LOG_STREAM),
      };

      const server = {
        // Lazy getter: the device holds the server and the server holds the
        // device, so one of the two references has to resolve on access.
        get device() {
          return btDevice;
        },
        connected: true,
        connect: async () => server,
        disconnect: () => {
          server.connected = false;
        },
        getPrimaryService: async (name: string) => {
          if (name !== SERVICE && name !== DEVICE_INFO) {
            throw new Error('unknown service ' + name);
          }
          return {
            uuid: name,
            isPrimary: true,
            device: server.device,
            getCharacteristic: async (c: string) => {
              const char = chars[c];
              if (!char) throw new Error('unknown char ' + c);
              return char;
            },
          };
        },
      };

      // `subscribeDisconnectWeb` hooks `gattserverdisconnected` on the device
      // itself, so the device — not just its characteristics — needs listeners.
      const deviceListeners: ((ev: Event) => void)[] = [];
      const btDevice = {
        id: 'baby-001',
        name: 'baby-001',
        gatt: server,
        addEventListener: (_t: string, l: (ev: Event) => void) => deviceListeners.push(l),
        removeEventListener: (_t: string, l: (ev: Event) => void) => {
          const i = deviceListeners.indexOf(l);
          if (i >= 0) deviceListeners.splice(i, 1);
        },
        forget: async () => {},
      };

      let picks = 0;
      (navigator as unknown as { bluetooth: unknown }).bluetooth = {
        requestDevice: async () => {
          picks += 1;
          if (cancelFirstPick && picks === 1) {
            // Chrome's "user dismissed the chooser" rejection.
            throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError');
          }
          return btDevice;
        },
        // Rehydrates permitted devices after a reload (`resolveWebEntry`).
        getDevices: async () => [btDevice],
      };
    },
    { cancelFirstPick },
  );
}

/** Removes Web Bluetooth entirely — a browser that cannot do BLE at all. */
async function removeWebBluetooth(page: Page) {
  await page.addInitScript(() => {
    delete (navigator as unknown as { bluetooth?: unknown }).bluetooth;
  });
}

async function gotoSettings(page: Page) {
  await page.goto('/');
  await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({ timeout: 15000 });
}

test.describe('Device Connectivity — Web Bluetooth', () => {
  test('Bluetooth tab is offered on the web app', async ({ page }) => {
    await installWebBluetoothStub(page);
    await gotoSettings(page);
    await openAddView(page);
    await expect(bluetoothTab(page)).toBeVisible();
  });

  test('adds the ESP32-S3 baby device over Bluetooth', async ({ page }) => {
    await installWebBluetoothStub(page);
    await gotoSettings(page);
    await openAddView(page);
    // Selecting the tab starts the scan, which on web means opening the chooser
    // (`startScanWeb` → `requestDevice`). Our stub resolves immediately, so the
    // ESP32-S3 shows up as a found row with an Add affordance.
    await bluetoothTab(page).click();
    await expect(page.getByText('1 found')).toBeVisible({ timeout: 5000 });

    const addRowButton = page.getByRole('button', { name: 'Add' }).first();
    await expect(addRowButton).toBeVisible();
    await addRowButton.click();

    // Adding returns the sheet to its list view, now that a device is
    // remembered, with the peripheral listed by name.
    await expect(page.getByText('Your devices')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('baby-001').first()).toBeVisible();
  });

  test('asks the user to enable Bluetooth when the browser exposes none', async ({ page }) => {
    await removeWebBluetooth(page);
    await gotoSettings(page);
    await openAddView(page);
    await bluetoothTab(page).click();
    // `isBleSupported()` is false, so no scan is attempted and the sheet tells
    // the user how to get Bluetooth instead of silently showing an empty list.
    await expect(
      page.getByText(
        'Bluetooth is not available in this browser. Use Chrome/Edge desktop or the iOS/Android app.',
      ),
    ).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('button', { name: 'Add' })).toHaveCount(0);
  });

  test('dismissing the chooser leaves a Rescan to ask the user again', async ({ page }) => {
    await installWebBluetoothStub(page, { cancelFirstPick: true });
    await gotoSettings(page);
    await openAddView(page);
    await bluetoothTab(page).click();

    // A dismissed chooser is an empty scan, not a failure — and the user must be
    // left a way to reopen it, since Web Bluetooth only ever prompts on a
    // deliberate gesture.
    await expect(page.getByText('0 found')).toBeVisible({ timeout: 5000 });
    const rescan = page.getByText('Rescan');
    await expect(rescan).toBeVisible();

    await rescan.click();
    await expect(page.getByText('1 found')).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('button', { name: 'Add' }).first()).toBeVisible();
  });
});
