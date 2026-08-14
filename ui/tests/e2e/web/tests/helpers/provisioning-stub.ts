import { expect, type Page } from '@playwright/test';
import { bluetoothTab, closeSheet, openAddView } from './devices-sheet';

export type ProvisioningStubOptions = {
  /** First `CONNECT:` answers `WIFI_FAILED` instead of associating. */
  failConnect?: boolean;
  /**
   * `SWITCH:ble` answers `SWITCH_FAILED:ble` and the device stays put.
   * `SWITCH:wifi` is refused unconditionally — see the Command handler.
   */
  failSwitch?: boolean;
  /**
   * Model the exclusivity invariant: `/health`, `/status` and `/transport` only
   * answer while a Wi-Fi transport is active, and fail like there is no route
   * otherwise (because there isn't one). Off by default — the provisioning
   * specs never take BLE down and expect HTTP to answer throughout.
   */
  exclusiveHttp?: boolean;
  /**
   * `POST /sleep` answers 500 and the device stays awake — the contract's only
   * documented sleep failure (e.g. a USB host holding the SD volume).
   */
  failSleep?: boolean;
};

/**
 * Web Bluetooth + HTTP stub for every Settings journey that needs a device.
 *
 * One closure backs BOTH wire surfaces, sharing a single `state.transport`, so
 * a BLE command that moves the device also moves what HTTP answers. That is
 * why this is a hand-written stub rather than Prism: `POST /transport` IS in
 * the OpenAPI contract and Prism would serve it, but Prism replays static
 * examples with no state, and these journeys are all state.
 *
 * Commands handled: STATUS → `TRANSPORT:<state>`, SCAN_WIFI →
 * `NETWORKS:`, `CONNECT:` → `CONNECTED:STA` + `WIFI_READY:<ip>` (or
 * `WIFI_FAILED` when `failConnect`), START_AP, PING, `SLEEP` →
 * `GOING_TO_SLEEP`, `CAPTURE` → `PHOTO:<id>`, and `SWITCH:<kind>` → the
 * transport-switch ack sequence. (GET_PREF/SET_PREF are gone from the
 * contract with the provisioning_strategy preference — the stub no longer
 * answers them, like the firmware.)
 *
 * HTTP: `/health`, `/status`, `POST /transport`, `POST /sleep` and
 * `POST /capture`, all gated on the same shared transport under
 * `exclusiveHttp`. `GET /photos/<id>` is NOT here: the preview is an `<img>`
 * element whose load bypasses `window.fetch`, so capture specs serve it with
 * `page.route()` instead.
 */
export async function installProvisioningBluetoothStub(
  page: Page,
  {
    failConnect = false,
    failSwitch = false,
    exclusiveHttp = false,
    failSleep = false,
  }: ProvisioningStubOptions = {},
) {
  await page.addInitScript(
    ({
      failConnect,
      failSwitch,
      exclusiveHttp,
      failSleep,
    }: {
      failConnect: boolean;
      failSwitch: boolean;
      exclusiveHttp: boolean;
      failSleep: boolean;
    }) => {
      const SERVICE = 'a1b2c3d4-1234-5678-9abc-def012345678';
      const DEVICE_INFO = '0000180a-0000-1000-8000-00805f9b34fb';
      const FIRMWARE = '00002a26-0000-1000-8000-00805f9b34fb';
      const COMMAND = 'a1b2c3d4-1234-5678-9abc-def012345679';
      const STATUS = 'a1b2c3d4-1234-5678-9abc-def01234567a';
      const LOG_CONTROL = 'a1b2c3d4-1234-5678-9abc-def01234567b';
      const LOG_STREAM = 'a1b2c3d4-1234-5678-9abc-def01234567c';

      const STA_IP = '192.168.4.42';
      // One full bunyan record as `Logger.cpp` emits it, one short internal
      // variant (no name/hostname/pid), and one truncated line.
      const logLines = [
        '{"name":"esp32","hostname":"esp32-s3","pid":1,"level":30,"tag":"WIFI",' +
          '"msg":"connected to HomeWiFi","time":123456,"v":0}\n',
        '{"level":50,"tag":"LOGGER","msg":"SD write incomplete: 12/512 bytes","time":42}\n',
        '{"level":30,"tag":"CAM","msg":"capturing fra\n',
      ];
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      let connectAttempts = 0;
      // Shared by the BLE CAPTURE opcode and POST /capture — one id sequence,
      // like the firmware's single durable photo counter.
      let capturedIds = 0;

      // Single source of truth for BOTH wire surfaces: the device's active
      // transport. Only a `SWITCH:` moves it — the provisioning `CONNECT:`
      // flow reports association over its own tokens and leaves the device on
      // `idle` until the app latches a transport of its own.
      // `sleeping` is terminal: once the device has gone down nothing answers
      // on either surface, which is exactly what the app has to cope with.
      const state = {
        transport: 'idle' as 'idle' | 'ble' | 'wifi_sta' | 'wifi_ap' | 'sleeping',
      };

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
            if (uuid === LOG_CONTROL) {
              // 0x01 = START, 0x00 = STOP. On START the device pushes lines on
              // the Log Stream characteristic — including the two shapes a real
              // reader has to survive: the Logger's short internal variant, and
              // a truncated line (the framing contract is explicitly
              // lossy-but-never-corrupt).
              const opcode = new Uint8Array(ab)[0];
              if (opcode === 0x01) {
                // Deliberately NOT a microtask: `start()` writes the opcode and
                // only installs the Log Stream subscription after that write
                // resolves. A real device takes milliseconds to answer; emitting
                // in the same tick would beat the subscriber and drop the lines.
                setTimeout(() => {
                  const stream = chars[LOG_STREAM];
                  if (!stream) return;
                  for (const payload of logLines) {
                    stream.__emit(payload);
                  }
                }, 100);
              }
              return;
            }
            if (uuid === COMMAND) {
              const cmd = decoder.decode(new Uint8Array(ab));
              const emit = (payload: string) => {
                const statusChar = chars[STATUS];
                if (statusChar) statusChar.__emit(payload);
              };
              queueMicrotask(() => {
                if (cmd === 'STATUS') {
                  emit('TRANSPORT:' + state.transport);
                } else if (cmd === 'SCAN_WIFI') {
                  emit('NETWORKS:HomeNet,GuestNet');
                } else if (cmd.startsWith('CONNECT:')) {
                  connectAttempts += 1;
                  if (failConnect && connectAttempts === 1) {
                    emit('WIFI_FAILED');
                  } else {
                    // Association IS a Wi-Fi bring-up, so it moves the shared
                    // transport: under `exclusiveHttp` the host surface has to
                    // come alive here, exactly as the firmware's
                    // `finalizeWifiBringUp()` makes it.
                    state.transport = 'wifi_sta';
                    emit('CONNECTED:STA');
                    emit('WIFI_READY:' + STA_IP);
                  }
                } else if (cmd === 'START_AP') {
                  // Moves the SHARED transport, like the real bring-up does —
                  // without this the hotspot mode was unexpressible even though
                  // the tokens were emitted.
                  state.transport = 'wifi_ap';
                  emit('CONNECTED:AP');
                  emit('WIFI_READY:192.168.4.1');
                } else if (cmd === 'SLEEP') {
                  // Device announces, then the link is gone. The app's session
                  // hook turns this into the sleeping presentation.
                  state.transport = 'sleeping';
                  emit('GOING_TO_SLEEP');
                } else if (cmd.startsWith('SWITCH:')) {
                  const kind = cmd.slice('SWITCH:'.length);
                  if (kind === 'wifi') {
                    // The device REFUSES this outright now: it meant "rejoin the
                    // network you already know", and credentials are never
                    // stored. Answered without a preceding SWITCHING:, like the
                    // contract's unknown-<kind> branch, and with no state
                    // change. The app reaches Wi-Fi with SCAN_WIFI + CONNECT:
                    // instead — nothing should send this any more, and this arm
                    // is what makes a regression to it visible.
                    emit('SWITCH_FAILED:wifi');
                    emit('TRANSPORT:' + state.transport);
                  } else {
                    // Accepted-switch ack sequence (gatt-profile Command block):
                    // SWITCHING:<kind>, then either the new transport or
                    // SWITCH_FAILED:<kind>, after which the device reverts and
                    // re-reports where it still is.
                    emit('SWITCHING:' + kind);
                    if (failSwitch) {
                      emit('SWITCH_FAILED:' + kind);
                      emit('TRANSPORT:' + state.transport);
                    } else {
                      state.transport = 'ble';
                      emit('TRANSPORT:ble');
                    }
                  }
                } else if (cmd === 'CAPTURE') {
                  // Result is a Status token, not a write response — exactly one
                  // PHOTO:<id> per attempt (gatt-profile Command block).
                  capturedIds += 1;
                  emit('PHOTO:' + capturedIds);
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
        // Under `exclusiveHttp` the surface exists only while Wi-Fi is the
        // active transport; a request outside that window must fail like there
        // is no route, because there isn't one.
        const httpUp =
          !exclusiveHttp || state.transport === 'wifi_sta' || state.transport === 'wifi_ap';

        if (url.includes('/sleep') && init?.method === 'POST') {
          // HTTP parity for the BLE SLEEP opcode: what makes "no connection"
          // reachable from Wi-Fi without first walking back to Bluetooth.
          if (!httpUp) throw new TypeError('Network request failed');
          if (failSleep) {
            return new Response(JSON.stringify({ error: 'SLEEP_REFUSED' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          // The device answers BEFORE tearing its radios down, so the body
          // settles this call and only then does the surface go away.
          state.transport = 'sleeping';
          return new Response(JSON.stringify({ status: 'sleeping' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }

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
        if (url.includes('/capture') && init?.method === 'POST') {
          // Synchronous on this surface: the response IS the result, id
          // included (no PHOTO: token on Wi-Fi — there is no BLE central).
          if (!httpUp) throw new TypeError('Network request failed');
          capturedIds += 1;
          return new Response(JSON.stringify({ id: capturedIds }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/health')) {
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
              ip: STA_IP,
              storage_free: 1073741824,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return originalFetch(input, init);
      };
    },
    { failConnect, failSwitch, exclusiveHttp, failSleep },
  );
}

export async function gotoSettings(page: Page) {
  await page.goto('/');
  await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({ timeout: 15000 });
}

export async function addBleDeviceAndOpenSettings(page: Page) {
  await gotoSettings(page);
  await openAddView(page);
  await bluetoothTab(page).click();
  await expect(page.getByText('1 found')).toBeVisible({ timeout: 5000 });
  await page.getByRole('button', { name: 'Add' }).first().click();
  await expect(page.getByText('baby-001').first()).toBeVisible({ timeout: 5000 });
  await closeSheet(page);
}

/**
 * Drive "Rejoin network" from the picker all the way onto the household network.
 *
 * Joining is a full provisioning run now — the device stores no credentials, so
 * every join is scan, pick, password. Several specs used to reach Wi-Fi with a
 * single click on the segment; they all need these three interactions instead,
 * and duplicating them would trip `yarn dup`.
 *
 * Leaves the app on Settings with the device on Wi-Fi.
 */
export async function joinHomeNetwork(page: Page, ssid = 'HomeNet') {
  await page.getByLabel('Rejoin network', { exact: true }).click();

  // The form scans on mount; the dropdown appears once NETWORKS: lands.
  await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 20000 });
  await page.getByLabel('Select a network').click();
  await page.getByLabel(ssid, { exact: true }).click();
  await page.getByLabel('Password', { exact: true }).fill('hunter2');
  // `exact` matters: a substring match also hits the picker's "No connection"
  // segment, which is on screen behind the modal.
  await page.getByLabel('Connect', { exact: true }).click();
}
