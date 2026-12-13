/// <reference types="node" />
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page } from '@playwright/test';
import { bluetoothTab, closeSheet, openAddView } from './devices-sheet';

/** IP the stub hands out in `WIFI_READY:` — the device's HTTP origin. */
export const STUB_STA_IP = '192.168.4.42';

export type ProvisioningStubOptions = {
  /** First `CONNECT:` answers `WIFI_FAILED` instead of associating. */
  failConnect?: boolean;
  /**
   * `SWITCH:ble` answers `SWITCH_FAILED:ble` and the device stays put.
   * `SWITCH:wifi` is refused unconditionally — see the Command handler.
   */
  failSwitch?: boolean;
  /**
   * Model the exclusivity invariant: `/health`, `/status` and `/bluetooth` only
   * answer while a Wi-Fi transport is active — including the coexistence
   * window after `POST /bluetooth`, until the Status subscribe completes the
   * switch — and fail like there is no route otherwise (because there isn't
   * one). Off by default — the provisioning
   * specs never take BLE down and expect HTTP to answer throughout.
   */
  exclusiveHttp?: boolean;
  /**
   * Where the device's HTTP surface lives. `'fetch'` (default) answers from
   * the in-page `window.fetch` patch below — fast, stateful, but the browser
   * never puts a request on the wire, so CORS (preflights, status of the
   * OPTIONS answer) is structurally invisible. `'network'` lets every
   * `http://<staIp>/…` call through to the real `fetch`, to be served by a
   * `startDeviceHttpServer()` on the Playwright host — the only way a spec
   * can observe whether the browser preflighted a request.
   */
  httpVia?: 'fetch' | 'network';
  /**
   * What `WIFI_READY:` announces, i.e. where the app will send HTTP. Defaults
   * to {@link STUB_STA_IP}; network-mode specs pass their server's
   * `127.0.0.1:<port>` (the app uses the token verbatim as the URL host).
   */
  staIp?: string;
  /**
   * `POST /sleep` answers 500 and the device stays awake — the contract's only
   * documented sleep failure (e.g. a USB host holding the SD volume).
   */
  failSleep?: boolean;
  /** Battery-capable device reply; null models silent legacy BLE firmware. */
  batteryToken?: string | null;
};

/**
 * Web Bluetooth + HTTP stub for every Settings journey that needs a device.
 *
 * One closure backs BOTH wire surfaces, sharing a single `state.transport`, so
 * a BLE command that moves the device also moves what HTTP answers. That is
 * why this is a hand-written stub rather than Prism: `POST /bluetooth` IS in
 * the OpenAPI contract and Prism would serve it, but Prism replays static
 * examples with no state, and these journeys are all state.
 *
 * Commands handled: STATUS → `TRANSPORT:<state>`, SCAN_WIFI →
 * `NETWORKS:`, `CONNECT:` → `CONNECTED:STA` + `WIFI_READY:<ip>` (or
 * `WIFI_FAILED` when `failConnect`), PING, `SLEEP` →
 * `GOING_TO_SLEEP`, `CAPTURE` → `PHOTO:<id>`, and `SWITCH:<kind>` → the
 * transport-switch ack sequence. (GET_PREF/SET_PREF are gone from the
 * contract with the provisioning_strategy preference — the stub no longer
 * answers them, like the firmware.)
 *
 * HTTP: `/health`, `/status`, `POST /bluetooth`, `POST /sleep` and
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
    httpVia = 'fetch',
    staIp = STUB_STA_IP,
    batteryToken,
  }: ProvisioningStubOptions = {},
) {
  await page.addInitScript(
    ({
      failConnect,
      failSwitch,
      exclusiveHttp,
      failSleep,
      httpVia,
      STA_IP,
      batteryToken,
    }: {
      failConnect: boolean;
      failSwitch: boolean;
      exclusiveHttp: boolean;
      failSleep: boolean;
      httpVia: 'fetch' | 'network';
      STA_IP: string;
      batteryToken?: string | null;
    }) => {
      const SERVICE = 'a1b2c3d4-1234-5678-9abc-def012345678';
      const DEVICE_INFO = '0000180a-0000-1000-8000-00805f9b34fb';
      const FIRMWARE = '00002a26-0000-1000-8000-00805f9b34fb';
      const COMMAND = 'a1b2c3d4-1234-5678-9abc-def012345679';
      const STATUS = 'a1b2c3d4-1234-5678-9abc-def01234567a';
      const LOG_CONTROL = 'a1b2c3d4-1234-5678-9abc-def01234567b';
      const LOG_STREAM = 'a1b2c3d4-1234-5678-9abc-def01234567c';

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
      const commands: string[] = [];
      let batteryReply = batteryToken;
      const eventSources = new Set<EventTarget>();

      // Enabled only for battery scenarios. Status events use the contract's
      // real JSON envelope; tests drive the device, never app stores/hooks.
      if (batteryToken !== undefined) {
        class DeviceEventSource extends EventTarget {
          constructor(_url: string) {
            super();
            eventSources.add(this);
            queueMicrotask(() => this.dispatchEvent(new Event('open')));
          }
          close() {
            eventSources.delete(this);
          }
        }
        Object.defineProperty(window, 'EventSource', { value: DeviceEventSource });
      }

      // Camera settings, shared by GET_CAM / SET_CAM: and GET / PUT /camera —
      // one store, like the firmware's single NVS namespace. This is precisely
      // what Prism cannot express: a PUT must change what the next GET returns,
      // and a REJECTED write must change nothing at all.
      const cameraVocab: Record<string, readonly string[]> = {
        light_frequency: ['hz50', 'hz60', 'auto'],
        exposure_bias: ['-2', '-1', '0', '1', '2'],
        low_light: ['on', 'off', 'auto'],
        orientation: ['normal', 'flip', 'mirror', 'rotate180'],
      };
      const camera: Record<string, string> = {
        light_frequency: 'hz50',
        exposure_bias: '0',
        low_light: 'auto',
        orientation: 'normal',
      };
      /** Strict, exactly like the device: unknown key or value changes nothing. */
      const applyCamera = (key: string, value: string): boolean => {
        const allowed = cameraVocab[key];
        if (allowed === undefined || !allowed.includes(value)) return false;
        camera[key] = value;
        return true;
      };
      const cameraCsv = () =>
        `light_frequency=${camera['light_frequency']},exposure_bias=${camera['exposure_bias']},` +
        `low_light=${camera['low_light']},orientation=${camera['orientation']},` +
        'sensor=OV3660,resolution=2048x1536,jpeg_quality=10';
      const cameraJson = () => ({
        light_frequency: camera['light_frequency'],
        exposure_bias: Number(camera['exposure_bias']),
        low_light: camera['low_light'],
        orientation: camera['orientation'],
        sensor: 'OV3660',
        resolution: '2048x1536',
        jpeg_quality: 10,
      });

      // Single source of truth for BOTH wire surfaces: the device's active
      // transport. Only a `SWITCH:` moves it — the provisioning `CONNECT:`
      // flow reports association over its own tokens and leaves the device on
      // `idle` until the app latches a transport of its own.
      // `sleeping` is terminal: once the device has gone down nothing answers
      // on either surface, which is exactly what the app has to cope with.
      const state = {
        transport: 'idle' as 'idle' | 'ble' | 'wifi_sta' | 'wifi_hotspot' | 'sleeping',
        // Coexistence window: `POST /bluetooth` was accepted, the Wi-Fi
        // transport is KEPT (HTTP keeps answering) and the device advertises
        // BLE beside it. The app's Status subscribe on the new link is what
        // completes the switch — see startNotifications below.
        switchPending: false,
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
              commands.push(cmd);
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
                } else if (cmd.startsWith('HOTSPOT:')) {
                  // The phone-hosted route. Unreachable from the web app (a
                  // browser cannot create a hotspot), but modelled so the stub
                  // matches the GATT contract rather than a subset of it.
                  state.transport = 'wifi_hotspot';
                  emit('CONNECTED:HOTSPOT');
                  emit('WIFI_READY:' + STA_IP);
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
                } else if (cmd === 'GET_BATTERY') {
                  if (batteryReply != null) emit(batteryReply);
                } else if (cmd === 'GET_CAM') {
                  emit('CAM:' + cameraCsv());
                } else if (cmd.startsWith('SET_CAM:')) {
                  // Parse on the FIRST ':' then the FIRST '=', like the device.
                  const rest = cmd.slice('SET_CAM:'.length);
                  const eq = rest.indexOf('=');
                  const key = eq > 0 ? rest.slice(0, eq) : '';
                  const value = eq > 0 ? rest.slice(eq + 1) : '';
                  // SILENCE on rejection is the contract — there is no failure
                  // token, and the app detects it by the reply not arriving.
                  if (applyCamera(key, value)) {
                    emit('CAM:' + cameraCsv());
                  }
                } else if (cmd === 'PING') {
                  emit('PONG');
                }
              });
            }
          },
          startNotifications: async () => {
            if (uuid === STATUS && state.switchPending) {
              // The firmware's LINK_READY point: confirm over the NEW link
              // first (LINK_READY, TRANSPORT:ble), then the Wi-Fi surface
              // goes away — `httpUp` follows `state.transport`. Deferred so
              // the subscriber that just attached receives the tokens.
              state.switchPending = false;
              state.transport = 'ble';
              setTimeout(() => {
                self.__emit('LINK_READY');
                self.__emit('TRANSPORT:ble');
              }, 0);
            }
            return self;
          },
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

      if (batteryToken !== undefined) {
        Object.defineProperty(window, '__batteryDevice', {
          value: {
            commands,
            get captures() {
              return capturedIds;
            },
            setReply: (token: string | null) => {
              batteryReply = token;
            },
            emit: (token: string) => {
              if (state.transport === 'wifi_sta') {
                for (const source of eventSources) {
                  source.dispatchEvent(
                    new MessageEvent('status', {
                      data: JSON.stringify({
                        event: token.split(':', 1)[0],
                        value: token.includes(':') ? token.slice(token.indexOf(':') + 1) : null,
                        token,
                        timestamp: Math.floor(performance.now()),
                      }),
                    }),
                  );
                }
              } else {
                chars[STATUS].__emit(token);
              }
            },
            disconnect: () => {
              server.connected = false;
              for (const listener of deviceListeners) {
                listener({ target: btDevice } as unknown as Event);
              }
            },
          },
        });
      }

      (navigator as unknown as { bluetooth: unknown }).bluetooth = {
        requestDevice: async () => btDevice,
        getDevices: async () => [btDevice],
      };

      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        // Network mode: the device surface is served by page.route(), so the
        // browser itself decides whether this call needs a CORS preflight.
        if (httpVia === 'network' && url.startsWith(`http://${STA_IP}/`)) {
          return originalFetch(input, init);
        }
        // Under `exclusiveHttp` the surface exists only while Wi-Fi is the
        // active transport; a request outside that window must fail like there
        // is no route, because there isn't one.
        const httpUp = !exclusiveHttp || state.transport === 'wifi_sta';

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

        if (url.includes('/bluetooth') && init?.method === 'POST') {
          // POST /bluetooth — High→Low over HTTP. Bodiless by contract. Opens
          // the coexistence window: the transport does NOT flip here.
          if (!httpUp) throw new TypeError('Network request failed');
          state.switchPending = true;
          return new Response(JSON.stringify({ transport: 'ble', state: 'switching' }), {
            status: 200,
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
        if (url.includes('/camera')) {
          if (!httpUp) throw new TypeError('Network request failed');
          if (init?.method === 'PUT') {
            const patch = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
            // All-or-nothing, like the device: validate the whole patch onto a
            // copy before committing any of it.
            const staged: Array<[string, string]> = [];
            for (const [key, value] of Object.entries(patch)) {
              const token = String(value);
              const allowed = cameraVocab[key];
              if (allowed === undefined || !allowed.includes(token)) {
                return new Response(JSON.stringify({ error: 'INVALID_VALUE' }), {
                  status: 400,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
              staged.push([key, token]);
            }
            for (const [key, token] of staged) camera[key] = token;
          }
          return new Response(JSON.stringify(cameraJson()), {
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
    { failConnect, failSwitch, exclusiveHttp, failSleep, httpVia, STA_IP: staIp, batteryToken },
  );
}

export type DeviceHttpServerOptions = {
  /**
   * How the device answers a CORS preflight (`OPTIONS`). `'ok'` is the
   * firmware after the fix (204 + Access-Control-Allow-*); `'not-found'` is
   * the firmware before it: `onNotFound` → 404, still decorated with the CORS
   * headers `enableCORS(true)` adds to every response — the exact answer that
   * made the browser refuse the old `POST /transport`.
   */
  preflight: 'ok' | 'not-found';
};

/** One request the server saw, in arrival order. */
export type SeenRequest = {
  method: string;
  path: string;
  /** The query string, parsed — what a bodiless route carries its values in. */
  query: Record<string, string>;
  /** Raw body as received; `''` for a bodiless request. */
  body: string;
  /** The `Content-Type` request header, if the browser sent one. */
  contentType?: string;
};

/**
 * `POST /clock` 200 example from `contracts/http/openapi.yaml`, verbatim
 * (`paths./clock.post.responses.200.content.application/json.example`).
 * 1765625400 is 2025-12-13T11:30:00Z — 12:30 in Paris.
 */
export const CLOCK_SET_EXAMPLE = { set: true, utc: 1765625400, utc_offset: 60 } as const;

export type DeviceHttpServer = {
  /** `127.0.0.1:<port>` — hand this to the stub as `staIp`. */
  address: string;
  requests: SeenRequest[];
  close: () => Promise<void>;
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': '*',
  'Access-Control-Allow-Headers': '*',
};

/**
 * The device's HTTP surface as a REAL server on the Playwright host — the
 * companion of `installProvisioningBluetoothStub(page, { httpVia: 'network',
 * staIp: server.address })`.
 *
 * Why a real socket and not `page.route()`: a fulfilled route is handed to the
 * renderer as if it were same-origin — Chromium never runs the CORS dance for
 * it (verified: a JSON POST goes through a 404-OPTIONS route untouched). Only
 * a genuinely cross-origin request from `localhost:8081` to `127.0.0.1:<port>`
 * gets preflighted, and a non-2xx preflight makes `fetch` reject before any
 * POST goes out. That is the one property the `/bluetooth` route must keep
 * (bodiless → CORS-simple → no preflight), and the one an in-page stub cannot
 * check.
 *
 * Serves `GET /health`, `GET /status`, `POST /bluetooth`, and `POST /clock`
 * (answered with the contract's 200 example whatever the query — specs assert
 * on what the APP sent, recorded in `requests`). The surface stays
 * up after the POST — coexistence: the firmware keeps Wi-Fi until the app
 * has subscribed over BLE, which this server cannot see; the in-page stub
 * models that side.
 */
export async function startDeviceHttpServer({
  preflight,
}: DeviceHttpServerOptions): Promise<DeviceHttpServer> {
  const requests: SeenRequest[] = [];

  const send = (res: ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, {
      ...CORS_HEADERS,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };

  const handle = (req: IncomingMessage, res: ServerResponse, body: string) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://device');
    const path = url.pathname;
    const contentType = req.headers['content-type'];
    requests.push({
      method,
      path,
      query: Object.fromEntries(url.searchParams),
      body,
      ...(contentType === undefined ? {} : { contentType }),
    });

    if (method === 'OPTIONS') {
      if (preflight === 'ok') send(res, 204);
      else send(res, 404, { error: 'not found' });
      return;
    }
    if (method === 'GET' && path === '/health') {
      send(res, 200, { status: 'ok' });
      return;
    }
    if (method === 'GET' && path === '/status') {
      send(res, 200, {
        mode: 'STA',
        current_transport: 'wifi_sta',
        ip: '127.0.0.1',
        storage_free: 1073741824,
      });
      return;
    }
    if (method === 'POST' && path === '/bluetooth') {
      send(res, 200, { transport: 'ble', state: 'switching' });
      return;
    }
    if (method === 'POST' && path === '/clock') {
      send(res, 200, CLOCK_SET_EXAMPLE);
      return;
    }
    send(res, 404, { error: 'not found' });
  };

  // Buffer the body before answering, so `requests` records whether one came.
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => handle(req, res, Buffer.concat(chunks).toString('utf8')));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    address: `127.0.0.1:${port}`,
    requests,
    // `close()` alone resolves only once every socket has ended, and the app
    // keeps polling over keep-alive until the page goes — so a teardown could
    // wait on a connection nobody will ever close. Drop them explicitly.
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      }),
  };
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
