import { test, expect, Page } from '@playwright/test';
import { bluetoothTab, closeSheet, openAddView } from './helpers/devices-sheet';

/**
 * Energy-mode switching on the WEB app (exclusive-energy-modes).
 *
 * Web flow under test: a Low device added over (stubbed) Web Bluetooth →
 * Settings shows the Energy mode picker → High is STA-ONLY (a browser cannot
 * join a SoftAP, `isLocalNetworkJoinSupported()` is false, so there is NO
 * hotspot dialog anywhere on web) → the switch runs `SWITCH:wifi` over BLE
 * and confirms over HTTP `GET /status` → back to Low via `POST /transport
 * {"transport":"ble"}` + BLE reconnect.
 *
 * STUBBING CHOICE (deliberate): the Docker app points EXPO_PUBLIC_API_URL at
 * Prism (http://prism:4010), and POST /transport IS in the OpenAPI contract so
 * Prism would serve it — but Prism replays static examples with no state, and
 * this journey is ALL state (HTTP must be dead while the device is Low, alive
 * after the switch, `current_transport` must flip, the POST must change what
 * the next GET returns). The in-page `window.fetch` stub below shares one
 * closure with the Web Bluetooth stub, so both wire surfaces read/write the
 * same `state.transport` — deterministic, and it exercises the exclusivity
 * invariant (HTTP unreachable in Low) that Prism structurally cannot.
 */
async function installTransportSwitchStub(
  page: Page,
  { failSwitch = false }: { failSwitch?: boolean } = {},
) {
  await page.addInitScript(
    ({ failSwitch }: { failSwitch: boolean }) => {
      const SERVICE = 'a1b2c3d4-1234-5678-9abc-def012345678';
      const DEVICE_INFO = '0000180a-0000-1000-8000-00805f9b34fb';
      const FIRMWARE = '00002a26-0000-1000-8000-00805f9b34fb';
      const COMMAND = 'a1b2c3d4-1234-5678-9abc-def012345679';
      const STATUS = 'a1b2c3d4-1234-5678-9abc-def01234567a';
      const LOG_CONTROL = 'a1b2c3d4-1234-5678-9abc-def01234567b';
      const LOG_STREAM = 'a1b2c3d4-1234-5678-9abc-def01234567c';

      const STA_IP = '192.168.1.60';
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();

      // Single source of truth for BOTH wire surfaces: the device's active
      // transport. 'ble'/'idle' ⇒ the HTTP surface is DOWN (exclusivity);
      // 'wifi_sta' ⇒ BLE is gone and HTTP answers.
      const state = { transport: 'idle' as 'idle' | 'ble' | 'wifi_sta' };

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
                  emit('TRANSPORT:' + state.transport);
                } else if (cmd === 'GET_PREF') {
                  emit('PREF:rejoin_first');
                } else if (cmd === 'SWITCH:wifi') {
                  // Accepted-switch ack (gatt-profile Command block):
                  // SWITCHING:wifi, then success (TRANSPORT:wifi_sta after
                  // the STA join — HTTP comes alive) or SWITCH_FAILED:wifi
                  // (no stored credentials — device reverts, stays put).
                  emit('SWITCHING:wifi');
                  if (failSwitch) {
                    emit('SWITCH_FAILED:wifi');
                    emit('TRANSPORT:' + state.transport);
                  } else {
                    state.transport = 'wifi_sta';
                    emit('CONNECTED:STA');
                    emit('WIFI_READY:' + STA_IP);
                    emit('TRANSPORT:wifi_sta');
                  }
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
        const httpUp = state.transport === 'wifi_sta';

        if (url.includes('/transport') && init?.method === 'POST') {
          // POST /transport {"transport":"ble"} — High→Low over HTTP.
          if (!httpUp) throw new TypeError('Network request failed');
          const body = JSON.parse(String(init.body ?? '{}')) as { transport?: string };
          if (body.transport === 'ble') {
            state.transport = 'ble';
            return new Response(JSON.stringify({ transport: 'ble', state: 'switching' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ error: 'UNKNOWN_TRANSPORT' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/health')) {
          // Exclusivity invariant: while BLE/idle is active the HTTP surface
          // is DOWN — a request must fail like there is no route, because
          // there isn't one.
          if (!httpUp) throw new TypeError('Network request failed');
          return new Response(JSON.stringify({ status: 'ok' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/status')) {
          if (!httpUp) throw new TypeError('Network request failed');
          return new Response(
            JSON.stringify({
              mode: 'STA',
              current_transport: 'wifi_sta',
              provisioning_strategy: 'rejoin_first',
              ip: STA_IP,
              storage_free: 1073741824,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return originalFetch(input, init);
      };
    },
    { failSwitch },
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

/** The picker's segments (Paper SegmentedButtons → aria-label on web). */
const lowSegment = (page: Page) => page.getByLabel('Low energy', { exact: true });
const highSegment = (page: Page) => page.getByLabel('High energy', { exact: true });

test.describe('Settings energy-mode switch (web, STA-only)', () => {
  test('Low → High over SWITCH:wifi, then High → Low over POST /transport', async ({ page }) => {
    await installTransportSwitchStub(page);
    await addBleDeviceAndOpenSettings(page);

    // A BLE-added device starts Low: the picker renders both segments, and the
    // single-glyph rule shows Bluetooth only.
    await expect(page.getByText('Energy mode', { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(lowSegment(page)).toBeVisible();
    await expect(highSegment(page)).toBeVisible();
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Wi-Fi Connected')).toHaveCount(0);

    // Web is STA-only: selecting High must go straight to SWITCH:wifi — no
    // hotspot consent dialog exists anywhere in this flow.
    await highSegment(page).click();
    await expect(page.getByText('Device hotspot failed')).toHaveCount(0);

    // Stub: SWITCHING:wifi → CONNECTED:STA → WIFI_READY → TRANSPORT:wifi_sta,
    // and /status starts answering. The switch resolves into High: single
    // Wi-Fi glyph, no Bluetooth glyph, picker settled (no switching row).
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel('Bluetooth Connected')).toHaveCount(0);
    await expect(page.getByText('Switching to High energy…')).toHaveCount(0);
    // In High the (Low-only) Wi-Fi provisioning card is gone.
    await expect(page.getByText('Set up Wi-Fi')).toHaveCount(0);

    // High → Low: POST /transport {"transport":"ble"} (stub answers 200
    // switching and kills the HTTP surface), then the BLE reconnect brings the
    // session back. Picker lands on Low, single Bluetooth glyph again.
    await lowSegment(page).click();
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByLabel('Wi-Fi Connected')).toHaveCount(0);
    await expect(page.getByText('Switching to Low energy…')).toHaveCount(0);
    await expect(page.getByText('Could not switch energy mode', { exact: false })).toHaveCount(0);
  });

  test('SWITCH_FAILED:wifi surfaces an inline failure and the device stays Low', async ({
    page,
  }) => {
    await installTransportSwitchStub(page, { failSwitch: true });
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Energy mode', { exact: true })).toBeVisible({ timeout: 10000 });
    await highSegment(page).click();

    // Device answers SWITCHING:wifi then SWITCH_FAILED:wifi (no stored creds).
    // Web is STA-only ⇒ the failure is the INLINE error (never the Android
    // retry-hotspot dialog), and the device stays Low: Bluetooth glyph, no
    // Wi-Fi glyph, and the provisioning card still offered.
    await expect(
      page.getByText('Could not switch energy mode. The device kept its current mode.'),
    ).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Device hotspot failed')).toHaveCount(0);
    await expect(page.getByLabel('Wi-Fi Connected')).toHaveCount(0);
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible();

    // OK dismisses the failure and the picker is usable again (retry possible).
    await page.getByLabel('OK', { exact: true }).click();
    await expect(
      page.getByText('Could not switch energy mode. The device kept its current mode.'),
    ).toHaveCount(0);
    await expect(highSegment(page)).toBeVisible();
  });
});
