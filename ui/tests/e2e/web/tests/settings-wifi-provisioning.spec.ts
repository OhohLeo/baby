import { test, expect, Page } from '@playwright/test';
import { bluetoothTab, closeSheet, openAddView } from './helpers/devices-sheet';

/**
 * Web Bluetooth stub with Wi-Fi provisioning command → Status notify simulation.
 * Handles STATUS → TRANSPORT:idle, SCAN_WIFI → NETWORKS:, CONNECT: →
 * CONNECTED:STA + WIFI_READY:<ip> (or WIFI_FAILED when failConnect), GET_PREF,
 * and SWITCH:<kind> → SWITCHING:<kind> + TRANSPORT:<kind'> (the
 * exclusive-energy-modes ack sequence; the full switch journey has its own
 * spec — settings-transport-switch.spec.ts).
 */
async function installProvisioningBluetoothStub(
  page: Page,
  { failConnect = false }: { failConnect?: boolean } = {},
) {
  await page.addInitScript(
    ({ failConnect }: { failConnect: boolean }) => {
      const SERVICE = 'a1b2c3d4-1234-5678-9abc-def012345678';
      const DEVICE_INFO = '0000180a-0000-1000-8000-00805f9b34fb';
      const FIRMWARE = '00002a26-0000-1000-8000-00805f9b34fb';
      const COMMAND = 'a1b2c3d4-1234-5678-9abc-def012345679';
      const STATUS = 'a1b2c3d4-1234-5678-9abc-def01234567a';
      const LOG_CONTROL = 'a1b2c3d4-1234-5678-9abc-def01234567b';
      const LOG_STREAM = 'a1b2c3d4-1234-5678-9abc-def01234567c';

      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      let connectAttempts = 0;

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
            if (uuid === COMMAND) {
              const cmd = decoder.decode(new Uint8Array(ab));
              const emit = (payload: string) => {
                const statusChar = chars[STATUS];
                if (statusChar) statusChar.__emit(payload);
              };
              queueMicrotask(() => {
                if (cmd === 'STATUS') {
                  emit('TRANSPORT:idle');
                } else if (cmd === 'GET_PREF') {
                  emit('PREF:rejoin_first');
                } else if (cmd === 'SCAN_WIFI') {
                  emit('NETWORKS:HomeNet,GuestNet');
                } else if (cmd.startsWith('CONNECT:')) {
                  connectAttempts += 1;
                  if (failConnect && connectAttempts === 1) {
                    emit('WIFI_FAILED');
                  } else {
                    emit('CONNECTED:STA');
                    emit('WIFI_READY:192.168.4.42');
                  }
                } else if (cmd === 'START_AP') {
                  emit('CONNECTED:AP');
                  emit('WIFI_READY:192.168.4.1');
                } else if (cmd.startsWith('SWITCH:')) {
                  // Accepted-switch ack sequence (gatt-profile Command block):
                  // SWITCHING:<kind> then TRANSPORT:<new kind>. Enough for the
                  // session's token mapping; the full switch journey (confirm
                  // probes, POST /transport back) lives in
                  // settings-transport-switch.spec.ts.
                  const kind = cmd.slice('SWITCH:'.length);
                  emit('SWITCHING:' + kind);
                  emit('TRANSPORT:' + (kind === 'wifi' ? 'wifi_sta' : 'ble'));
                } else if (cmd === 'PING') {
                  emit('PONG');
                }
              });
            }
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

      const chars: Record<string, ReturnType<typeof mkChar>> = {
        [FIRMWARE]: mkChar(FIRMWARE, encoder.encode('baby-fw-1.0.0')),
        [COMMAND]: mkChar(COMMAND),
        [STATUS]: mkChar(STATUS),
        [LOG_CONTROL]: mkChar(LOG_CONTROL),
        [LOG_STREAM]: mkChar(LOG_STREAM),
      };

      const server = {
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

      (navigator as unknown as { bluetooth: unknown }).bluetooth = {
        requestDevice: async () => btDevice,
        getDevices: async () => [btDevice],
      };

      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/health')) {
          return new Response(JSON.stringify({ status: 'ok' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/status')) {
          return new Response(
            JSON.stringify({
              mode: 'STA',
              current_transport: 'wifi_sta',
              provisioning_strategy: 'rejoin_first',
              ip: '192.168.4.42',
              storage_free: 1073741824,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return originalFetch(input, init);
      };
    },
    { failConnect },
  );
}

async function gotoSettings(page: Page) {
  await page.goto('/');
  await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({ timeout: 15000 });
}

async function addBleDeviceAndOpenSettings(page: Page) {
  await gotoSettings(page);
  await openAddView(page);
  await bluetoothTab(page).click();
  await expect(page.getByText('1 found')).toBeVisible({ timeout: 5000 });
  await page.getByRole('button', { name: 'Add' }).first().click();
  await expect(page.getByText('baby-001').first()).toBeVisible({ timeout: 5000 });
  await closeSheet(page);
}

test.describe('Settings Wi-Fi provisioning (v2)', () => {
  test('shows Set up Wi-Fi on Settings and completes Station connect', async ({ page }) => {
    await installProvisioningBluetoothStub(page);
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Set up Wi-Fi')).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByText('Choose a network for this device', { exact: false }),
    ).toBeVisible();

    // exclusive-energy-modes transparency: provisioning IS a switch to High.
    await expect(
      page.getByText('Setting up Wi-Fi switches the device to High energy.'),
    ).toBeVisible();

    // SoftAP is opt-in — never auto-started; CTA is present beside the Station form.
    await expect(page.getByLabel('Use device hotspot')).toBeVisible({ timeout: 10000 });

    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 10000 });
    await page.getByLabel('Select a network').click();
    await page.getByText('HomeNet', { exact: true }).click();
    await page.getByLabel('Password').fill('secret');
    await page.getByLabel('Connect').click();

    await expect(page.getByText('Set up Wi-Fi')).toBeHidden({ timeout: 15000 });
  });

  test('WIFI_FAILED keeps Set up Wi-Fi mounted and rescans networks', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { failConnect: true });
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Set up Wi-Fi')).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 10000 });
    await page.getByLabel('Select a network').click();
    await page.getByText('HomeNet', { exact: true }).click();
    await page.getByLabel('Password').fill('wrong');
    await page.getByLabel('Connect').click();

    // Failure must not paint a connected SoftAP IP — WifiSetup stays mounted
    // and the auto-rescan repopulates the network picker.
    await expect(page.getByText('Set up Wi-Fi')).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('192.168.4.1')).toHaveCount(0);
  });
});
