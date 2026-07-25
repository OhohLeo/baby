v---
spec: ui
id: 2026-07-24-1125-c844afb6-ble-logs-pairing
status: agreed
objection_count: 0
---

# UI Review — BLE logs pairing

> Source of truth read for this review:
> - `features/2026-07-24-1125-c844afb6-ble-logs-pairing/feature.md` (shared contract; §2 Data Schema + Behavior + §5 Open Questions now pin the on-wire values and the handleConnect/provisioning scope).
> - `contracts/ble/gatt-profile.yaml` (on-wire GATT profile; Log Control / Log Stream comments now carry NORMATIVE opcodes + framing + MTU).
> - Existing UI under `ui/src/` (see §7 Examples for the files consulted).

## 1. Verdict

**Feasible — no open objections.** Round 1 raised 9 objections; the Tech Lead
pinned the 4 on-wire items normatively in `feature.md` §2 and
`contracts/ble/gatt-profile.yaml`, and issued judge decisions on the 5
UI-internal items. All 9 are settled in §3 below and mirrored into the §4
Implementation Plan. No genuinely new UI-side infeasibility was introduced by
the resolutions.

## 2. Active Objections

(none — see §3)

## 3. Resolved Objections

All 9 round-1 objections are resolved. Each is annotated with the pinned value
or the judge decision that closed it; the §4 plan implements them concretely.

- **#1 — `ui-ble-library-premise`** — **resolved.** Confirmed
  `react-native-ble-plx@^3.5.1` is already in `ui/package.json` (line 20) and is
  the engine behind `ui/src/services/ble.ts`; NO new runtime dependency is
  required — the work is extending `ble.ts` + `BLE_UUIDS` for the two new
  characteristics. `ui/AGENTS.md`'s "Available libraries" table is stale (it
  omits `ble-plx`, `zod`, `i18n-js`, `async-storage`, `netinfo`,
  `wifi-reborn`, `zeroconf`, `gesture-handler`, `reanimated`, `worklets`) —
  that is a **doc-staleness note to fix separately**, NOT a feature blocker.
  Implementation imposes a non-functional follow-up TODO in `ui/AGENTS.md`'s
  table (out of this feature's commit set).

- **#2 — `ble.log_control` (opcodes)** — **resolved.** Pinned in
  `feature.md` §2 and `gatt-profile.yaml` Log Control comment:
  `START = 0x01`, `STOP = 0x00`; `0x02–0xFF` unknown → device logs WARNING +
  ignores (write-without-response-class). Mirrored as named constants
  `BLE_LOG_OPCODES = { START: 0x01, STOP: 0x00 } as const` in
  `ui/src/constants/ble.ts`.

- **#3 — `ble.log_stream` (fragment reassembly)** — **resolved.** Pinned in
  `feature.md` §2 and `gatt-profile.yaml` Log Stream comment: exactly one
  complete JSON log line per notification, UTF-8, `\n`-terminated, no
  coalescing; over-cap lines truncated + `\n`-terminated (lossy, never
  corrupt); app buffers ≤ 512 B per line. The `LogLine` reassembler buffers
  UTF-8 bytes from a notification until it sees `\n` (cap 512 B), then emits
  one line. It does NOT need to fit `BleNotificationSchema` in
  `ui/src/types/ble-payloads.ts` (it's not a JSON status token) — it gets its
  own `parseLogLine` helper in a new `ui/src/types/log-line.ts`.

- **#4 — `ui.logs.cadence` (render perf)** — **resolved.** Per the judge decision:
  (a) flush the log buffer to the view at most every ~50 ms via a
  `setInterval`-driven raf-ish batch flush;
  (b) max retained **1000 log lines** with FIFO eviction;
  (c) **React Native core `FlatList`** (NO new dependency —
  `@shopify/flash-list` rejected) with `getItemLayout` + capped
  `initialNumToRender`;
  (d) if the notify rate exceeds the throttle window, drop intermediate
  fragments rather than grow the buffer unboundedly.

- **#5 — `ble.mtu` (ownership)** — **resolved.** Pinned: device sets the MTU
  (target 512, minimum 256; refuses streaming below 256). App reads
  `ble.device.mtu` after connect; app MAY call `device.requestMtu(512)` as an
  **Android-only** fallback (never on iOS — iOS does not allow the central to
  request). `pairDevice` wraps this: connect + discover + (Android) `requestMtu`; cache the connected `Device` so callers can read `.mtu`.

- **#6 — `ui.logs.lifecycle_on_disconnect` (buffer + teardown)** — **resolved.** Per the judge decision: max retained 1000 lines (FIFO). Teardown order on disconnect:
  1. flip the UI toggle (the Start/Stop switch) to off;
  2. unsubscribe Log Stream (`Subscription.remove()`);
  3. emit Stop opcode `0x00` to Log Control *if the BLE link is still alive* (best-effort; swallow write error);
  4. clear the log buffer;
  5. reset `paired: false` + `connected: false` + `btState:'disconnected'` + `wifiState:'disconnected'`.
  The teardown is implemented in `useLogStreaming`'s effect cleanup, triggered
  when the active device's `paired` flag flips false (driven by `handleDisconnect`
  in `DevicesList`).

- **#7 — `Device.btState` / `ConnectionState` (type model / icons)** — **resolved.** Add a **`paired: boolean`** field to `Device` (do NOT overload `ConnectionState`). `ConnectionState = 'connected' | 'disconnected'` is left unchanged so the legacy (currently unused) Wi-Fi provisioning flow keeps compiling. `ConnectionIcons` render rules:
  - BT icon rendered green iff `paired`, never rendered when `!paired`;
  - Wi-Fi icon rendered (present-only) iff `paired`, never rendered when `!paired`;
  - when `!paired` render NEITHER icon (empty row);
  - a11y labels move from `Bluetooth ${btState}` / `Wi-Fi ${wifiState}` to the present/paired vocabulary (see #9).

- **#8 — `handleConnect` vs Wi-Fi provisioning** — **resolved.** Per
  `feature.md` §2 Behavior (Scope of the HTTP removal): the existing
  `handleConnect` (which calls `http.fetchHealth`) is replaced wholesale by a
  NEW lightweight BLE pairing entry point `ble.pairDevice(deviceId)` — a thin
  wrapper around `ble.connect` + `discoverAllServicesAndCharacteristics` (+
  Android-only `requestMtu`). The separate Wi-Fi provisioning flow
  (`connection-manager.connect`, which itself calls `fetchHealth` and is
  currently NOT invoked from any UI screen) is left untouched and out of
  scope; its stale `fetchHealth` call is pre-existing dead code. The new
  `handleConnect` therefore calls `ble.pairDevice`, NOT
  `connectionManager.connect`. Likewise `handleDisconnect` is rewritten to
  invoke the §6 teardown via `useLogStreaming` cleanup + `ble.disconnect` (it
  no longer drives the Wi-Fi provisioning path, which was never invoked from
  any screen anyway).

- **#9 — `ui.i18n.logs` + a11y** — **resolved.** Final translation keys
  (mirrored in BOTH `ui/src/i18n/translations/en.ts` and `fr.ts`, and added
  to the `TranslationDictionary` type exported from `en.ts` so the derived
  `Key` type stays complete):
  - `logs.sectionTitle`, `logs.startStreaming`, `logs.stopStreaming`,
    `logs.streaming`, `logs.idle`, `logs.empty`, `logs.stopped`,
    `logs.bufferTruncated` (new `logs` namespace);
  - `common.present` (new — reuse existing `common.paired`);
  - `nav.toggleLogStreaming` (new — interpolates `{{name}}`);
  - `logs.viewLabel` (new — interpolates `{{name}}`).
  a11y:
  - the Start/Stop toggle uses `accessibilityRole='switch'` +
    `accessibilityLabel={t('nav.toggleLogStreaming', { name })}`;
  - the log view (the `FlatList` container) uses
    `accessibilityLabel={t('logs.viewLabel', { name })}`;
  - `ConnectionIcons` per-icon accessibility labels migrate to
    `t('common.bluetooth') + ' ' + t('common.paired')` / `t('common.wifi') +
    ' ' + t('common.present')` when `paired`, and are omitted entirely when
    `!paired` (no icons to label).

## 4. Implementation Plan

All paths are real; see §7 Examples for the existing exports referenced.

### 4.1 BLE service layer — `ui/src/services/ble.ts`

Extend with four new exported functions (native + Web parity, mirroring the
existing `subscribeStatus` / `connect` / `sendCommand` shape):

```ts
// New exports (additions; existing exports unchanged):

/** Lightweight BLE pairing — replaces the HTTP fetchHealth path. */
export async function pairDevice(deviceId: string): Promise<Device> {
  if (Platform.OS === 'web') return connectWeb(deviceId) as unknown as Promise<Device>;
  const mgr = initialize();
  const device = await mgr.connectToDevice(deviceId);
  await device.discoverAllServicesAndCharacteristics();
  // Android-only MTU fallback (per feature.md §2 / decision #5).
  if (Platform.OS === 'android') {
    try { await device.requestMtu(512); } catch { /* device sets it; ignore */ }
  }
  connectedDevices.set(deviceId, device); // module-level cache (see below)
  return device;
}

export async function startLogStreaming(deviceId: string): Promise<void> { /* write opcode 0x01 */ }
export async function stopLogStreaming(deviceId: string): Promise<void>  { /* write opcode 0x00 */ }
export function subscribeLogStream(
  deviceId: string,
  onLine: (line: string) => void,
): Subscription { /* monitor Log Stream char; reassemble per §4.4 */ }
```

- `startLogStreaming` / `stopLogStreaming` use
  `mgr.writeCharacteristicWithoutResponseForDevice` (the contract pins
  write-without-response-class for Log Control) on
  `BLE_UUIDS.LOG_CONTROL_CHARACTERISTIC` with a single-byte base64 payload
  computed from `BLE_LOG_OPCODES.START` / `.STOP`.
- `subscribeLogStream` uses `mgr.monitorCharacteristicForDevice` on
  `BLE_UUIDS.LOG_STREAM_CHARACTERISTIC` and decodes via `atob` +
  `parseLogLine` (§4.4). It returns a `Subscription` whose `remove()` stops
  notifications (mirrors `subscribeStatus`).
- A new module-level `const connectedDevices = new Map<string, Device>()`
  caches the connected ble-plx `Device` returned by `pairDevice`, so
  `subscribeLogStream` / `stopLogStreaming` can read `device.mtu` and a
  teardown can call `device.isConnected()` if needed. (`webDevices` already
  serves the web side.)
- Web Bluetooth parity: `pairDeviceWeb` == `connectWeb`;
  `startLogStreamingWeb`/`stopLogStreamingWeb` write a 1-byte
  `Uint8Array` to the Log Control characteristic via `writeValueWithoutResponse`
  (the Web Bluetooth API exposes this on writable characteristics); `subscribeLogStreamWeb`
  mirroring `subscribeStatusWeb` (addEventListener + startNotifications + a
  `remove()` closure).
- Generate the new UUIDs from `BLE_UUIDS.LOG_CONTROL_CHARACTERISTIC` /
  `LOG_STREAM_CHARACTERISTIC` (added in §4.2 — no string literals in `ble.ts`).

### 4.2 BLE constants — `ui/src/constants/ble.ts`

```ts
export const BLE_UUIDS = {
  // … existing entries …
  LOG_CONTROL_CHARACTERISTIC: 'a1b2c3d4-1234-5678-9abc-def01234567b',
  LOG_STREAM_CHARACTERISTIC:  'a1b2c3d4-1234-5678-9abc-def01234567c',
} as const;

// Pinned in feature.md §2 + gatt-profile.yaml Log Control comment.
export const BLE_LOG_OPCODES = { START: 0x01, STOP: 0x00 } as const;

// Max in-app buffered line length (per feature.md §2 — app MUST support 512 B).
export const BLE_LOG_LINE_MAX = 512;
```

### 4.3 Log-line reassembler — new `ui/src/types/log-line.ts`

```ts
// Reassembles BLE Log Stream notification payloads into complete UTF-8 lines.
// NOT a BleNotificationSchema token — lives alongside ble-payloads.ts.
export const BLE_LOG_FRAGMENT_MAX_DEFAULT = 247; // fallback when MTU unknown

export function parseLogLine(payload: string, max = BLE_LOG_LINE_MAX): string | null {
  // device guarantees exactly one '\n'-terminated line per notification.
  const line = payload.endsWith('\n') ? payload.slice(0, -1) : payload;
  return line.length > max ? line.slice(0, max) /* truncated, no '\n' */ : line;
}
```

(Plus a small testable `LogLineReassembler` class for the partial-fragment edge
case where a single notification underflows or where a future device send splits
across notifications — handles a rolling ≤512-B byte buffer, emits on `\n`,
truncates at the cap. Used by `subscribeLogStream`.)

### 4.4 Device type model — `ui/src/types/device.ts`

```ts
export interface Device {
  // … existing fields …
  paired: boolean; // NEW — drives paired/present iconography + LogsSection visibility
}
```

- All device-create sites get `paired: false` at construction. `grep` finds
  them: `DevicesAdd.tsx` (`addDevice` callers — scan callback + manual add),
  plus any test fixtures. A single `makeDevice(...)` factory helper is the
  right place to centralize `paired` (out of this spec's scope if no helper
  exists — enumerate the call sites in step §5.2 of the commit set).
- `btState` / `wifiState` stay on the interface (used by the unused legacy
  provisioning flow) — no enum change.

### 4.5 Connection icons — `ui/src/components/ConnectionIcons.tsx`

Rewrite the props to drive off `paired: boolean`:

```ts
type ConnectionIconsProps = {
  paired: boolean;
  size?: number;
  gap?: number;
};
```

Render rules (judge decision #7):
- `paired === true` → render BT `Icon` in `t.primary` (green) AND Wi-Fi `Icon`
  in `t.primary` (Wi-Fi present-only, single colour; no separate
  connected/disconnected state);
- `paired === false` → render an empty `View` of the same height (so the row
  layout in `DeviceCard` / `DeviceRow` doesn't shift when toggling; width 0
  with `gap` ignored is fine — the row already `gap`s the next sibling).
- a11y: when `paired`, BT icon wrapper gets
  `accessibilityLabel={t('common.bluetooth') + ' ' + t('common.paired')}`;
  Wi-Fi icon wrapper gets
  `accessibilityLabel={t('common.wifi') + ' ' + t('common.present')}`. When
  `!paired`, the empty wrapper omits the label.
- Consumers `DeviceCard.tsx` (size 22) and `DeviceRow.tsx` (size 18, gap 6)
  change their call from
  `<ConnectionIcons btState={device.btState} wifiState={device.wifiState} … />`
  to `<ConnectionIcons paired={device.paired} … />`. **No other prop changes
  to `DeviceCard`/`DeviceRow`** — the pairing flag propagates through the
  shared `Device` object via `useDevicesPanel().updateDevice`.

### 4.6 `handleConnect` rewrite — `ui/src/components/DevicesList.tsx`

Replace the HTTP `fetchHealth` body with `ble.pairDevice`:

```ts
const handleConnect = async (device: Device) => {
  try {
    await ble.pairDevice(device.id);
    updateDevice(device.id, { paired: true, connected: true, btState: 'connected', wifiState: 'connected' });
    onSnackbar(translate('devicesSheet.connectedMessage', { name: device.short }));
  } catch (err) {
    console.warn('BLE pair failed', err);
    // graceful — device remains in the discovered list (feature.md §2)
  }
};

const handleDisconnect = async (device: Device) => {
  // §4.8 teardown steps 1–4 run via useLogStreaming effect cleanup when
  // `paired` flips false; here we drive the icon/state reset + BLE disconnect.
  updateDevice(device.id, { paired: false, connected: false, btState: 'disconnected', wifiState: 'disconnected' });
  try { await ble.stopLogStreaming(device.id); } catch {} // best-effort Stop opcode if still linked
  try { await ble.disconnect(device.id); } catch {}
  onSnackbar(translate('devicesSheet.disconnectedMessage', { name: device.short }));
};
```

- Remove the `import { fetchHealth } from '@/services/http'` line (the demo
  HTTP path is gone from this entry; `connection-manager.ts` keeps its own
  internal `fetchHealth` reference untouched — pre-existing dead code).
- `useConnection().disconnect` is no longer called from `handleDisconnect`
  (it was the Wi-Fi provisioning path; never invoked from any screen).

### 4.7 `LogsSection` + `useLogStreaming` (new) — slotted into `SettingsScreen`

New `ui/src/components/LogsSection.tsx` and `ui/src/hooks/use-log-streaming.ts`.
`SettingsScreen.tsx` renders `<LogsSection device={device} />` between the
existing `DeviceCard` block (lines 49–80) and the `common.about` `M3Card`
block (lines 82–91), guarded by `device?.paired`:

```tsx
{device?.paired ? (
  <>
    <SectionLabel>{translate('logs.sectionTitle')}</SectionLabel>
    <LogsSection device={device} />
  </>
) : null}
```

`LogsSection` (Paper + core FlatList, no new dep):

```tsx
const LogsSection = ({ device }: { device: Device }) => {
  const { t } = useLocale();
  const tTheme = useThemeTokens();
  const { streaming, lines, capped, start, stop } = useLogStreaming(device);
  return (
    <M3Card style={styles.sectionCard}>
      <View style={styles.headerRow}>
        <Text>{t('logs.sectionTitle')}</Text>
        <Switch
          value={streaming}
          onValueChange={streaming ? stop : start}
          accessibilityRole="switch"
          accessibilityLabel={t('nav.toggleLogStreaming', { name: device.short })}
        />
      </View>
      <FlatList
        data={lines}
        keyExtractor={(item, i) => `${i}`}
        renderItem={({ item }) => <Text style={styles.logLine}>{item}</Text>}
        getItemLayout={(_, i) => ({ length: LOG_LINE_HEIGHT, offset: LOG_LINE_HEIGHT * i, index: i })}
        initialNumToRender={20}
        accessibilityLabel={t('logs.viewLabel', { name: device.short })}
        ListEmptyComponent={<Text>{t('logs.empty')}</Text>}
      />
      {capped && <Text style={styles.capHint}>{t('logs.bufferTruncated')}</Text>}
    </M3Card>
  );
};
```

States per feature.md §4 + ≤500ms budget:
- **Loading:** none — toggling Start is essentially instant; while the opcode
  is in flight the Switch stays in the requested state and a tiny inline
  `ActivityIndicator` is shown only if `start()`/`stop()` exceeds ~200ms
  (rare; never blocks the toggle).
- **Empty:** the `logs.empty` `ListEmptyComponent` is shown between pair and
  first line.
- **Error:** pairing/streaming failures are caught and surfaced via a small
  `Text` with `t('logs.stopped')` + the underlying message (no Banner/Banner-
  style crash). Switch reverts to off.
- **Truncated buffer:** `logs.bufferTruncated` hint appears when `capped===
  true` (FIFO eviction has kicked in).

`useLogStreaming(device)` hook:

```ts
type UseLogStreaming = { streaming: boolean; lines: string[]; capped: boolean; start: () => void; stop: () => void; };

export function useLogStreaming(device: Device): UseLogStreaming {
  const [streaming, setStreaming] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [capped, setCapped] = useState(false);
  // refs to avoid re-renders on every notification:
  const pendingRef = useRef<string[]>([]);     // unflushed line batch
  const subRef    = useRef<Subscription | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // §4.7a flush: every ~50ms, copy pendingRef into `lines` (FIFO at 1000).
  // §4.7b backpressure: if pendingRef.length exceeds a high-water mark
  //   (e.g. 200 unflushed), drop the oldest half and set capped=true.

  const start = useCallback(async () => {
    if (streaming) return;
    await ble.startLogStreaming(device.id);
    const sub = ble.subscribeLogStream(device.id, (line) => {
      pendingRef.current.push(line);
    });
    subRef.current = sub;
    flushTimerRef.current = setInterval(flushNow, 50);
    setStreaming(true);
  }, [device.id, streaming]);

  const stop = useCallback(async () => {
    setStreaming(false);
    if (flushTimerRef.current) clearInterval(flushTimerRef.current);
    flushTimerRef.current = null;
    subRef.current?.remove();
    subRef.current = null;
    try { await ble.stopLogStreaming(device.id); } catch {}
    pendingRef.current = [];
    // NOTE: we DO NOT clear `lines` here — Stop just halts new data.
    // Clearing the log view happens on disconnect only.
  }, [device.id]);

  // Teardown on `paired` flip false (decision #6 — order 1..4):
  useEffect(() => {
    if (device.paired) return;
    // step 1 (UI toggle) is the visible Switch value — driven by `streaming`.
    if (flushTimerRef.current) clearInterval(flushTimerRef.current);
    subRef.current?.remove();        // step 2
    subRef.current = null;
    ble.stopLogStreaming(device.id).catch(() => {}); // step 3 — best-effort
    setLines([]);                    // step 4 — clear log buffer
    setCapped(false);
    setStreaming(false);
    pendingRef.current = [];
  }, [device.id, device.paired]);

  // On unmount, tear down (4 still applies — the parent guards render on paired).
  useEffect(() => () => {
    subRef.current?.remove();
    if (flushTimerRef.current) clearInterval(flushTimerRef.current);
  }, []);

  return { streaming, lines, capped, start, stop };
}
```

The teardown order in §3 #6 — flip toggle (Switch.value = streaming, set
false), unsubscribe, emit Stop, clear buffer — is implemented above.
`handleDisconnect` in `DevicesList` then sets `paired:false` (and the icon
state reset, §4.6), which both unmounts `LogsSection` AND triggers the
`useLogStreaming` cleanup effect.

### 4.8 Localization — `ui/src/i18n/translations/en.ts` + `fr.ts` + dictionary

Add the new namespace + keys (both object literal AND `TranslationDictionary`
type so the derived `Key` stays complete):

| Key | en | fr |
| --- | --- | --- |
| `common.present` | `Present` | `Présent` |
| `nav.toggleLogStreaming` | `Toggle log streaming for {{name}}` | `Activer le flux de journaux pour {{name}}` |
| `logs.sectionTitle` | `Logs` | `Journaux` |
| `logs.startStreaming` | `Start streaming` | `Démarrer le flux` |
| `logs.stopStreaming` | `Stop streaming` | `Arrêter le flux` |
| `logs.streaming` | `Streaming…` | `Flux en cours…` |
| `logs.idle` | `Idle` | `Inactif` |
| `logs.empty` | `No log lines yet.` | `Aucun journal.` |
| `logs.stopped` | `Streaming stopped` | `Flux arrêté` |
| `logs.bufferTruncated` | `Buffer full — oldest lines evicted` | `Tampon plein — lignes les plus anciennes supprimées` |
| `logs.viewLabel` | `Log view for {{name}}` | `Vue des journaux pour {{name}}` |

`common.paired` already exists in both dictionaries — reused as-is for the BT
a11y label.

### 4.9 Jest specs + mocks

- Extend `ui/src/services/__tests__/ble.test.ts` inline-mock style:
  - Add `mockWriteWithoutResponse` to the inline `jest.mock(...)` factory and
    hook it into the `BleManager` mock (alongside the existing
    `mockWrite`/`mockMonitor`/etc.).
  - Add tests: `pairDevice` writes the START opcode byte over
    `writeCharacteristicWithoutResponseForDevice` to the Log Control char;
    `params` equal `BLE_UUIDS.BABY_CONTROL_SERVICE` + the new
    `LOG_CONTROL_CHARACTERISTIC`; decoded payload is the single byte `0x01`.
    Symmetric for STOP and `0x00`. Verify Android `requestMtu` is invoked on
    Android-only (use `Platform.OS` mock) and NOT on iOS.
  - Add tests for `subscribeLogStream`: emit a `\n`-terminated UTF-8 fragment
    via the `monitor` mock callback → `onLine` fires with the denuded line;
    emit a fragment longer than `BLE_LOG_LINE_MAX` → truncated to the cap.
- New `ui/src/hooks/__tests__/use-log-streaming.test.tsx`: a small
  `@testing-library/react-hooks` style spec verifying the 50-ms flush, the
  1000-line FIFO cap (synthesize 1500 emits and assert only the trailing 1000
  remain + `capped===true`), and the `paired`-flip teardown (subscription
  removed + Stop opcode sent + buffer cleared).
- New `ui/src/components/__tests__/connection-icons.test.tsx`: snapshot/assert
  empty width when `!paired`; asset BT green + Wi-Fi present when `paired`;
  asset a11y labels.
- `ui/src/components/__tests__/logs-section.test.tsx`: assert the Switch has
  `accessibilityRole='switch'` + the i18n label; assert empty state uses
  `logs.empty`; assert the cap hint shows when `capped` is true.

### 4.10 Performance budget

- Pairing (`pairDevice`) is one BLE connect + discovery + an Android MTU
  request — well under the 500ms budget (real BLE latency is comparable to
  the legacy `fetchHealth` HTTP round trip).
- Log streaming render: notifications hand off to a 50ms-batched flush; the
  FlatList with `getItemLayout` keeps the render path O(1) per row and the
  backpressure drop prevents unbounded growth. No measurable UI-thread
  effect at typical (<50 lines/s) rates.

### 4.11 Non-blocking follow-up (NOT in this feature's commits)

- `ui/AGENTS.md` "Available libraries" table is stale (omits ble-plx, zod,
  i18n-js, several RN community packages) — correction to be filed as a
  doc-only follow-up; tracked here as a `TODO` so it is not lost but does not
  gate this feature.

## 5. Commit Plan

Ordered atomic Conventional-Commit subjects (≤50 chars), each with one sentence
of contents. Type-scope follows existing repo convention (`feat(ble)`,
`feat(ui)`, `feat(i18n)`, `test(ui)`).

1. `feat(ble): add Log Control + Stream UUIDs/opcodes` — Extend `BLE_UUIDS`
   with the two new characteristic UUIDs and add `BLE_LOG_OPCODES =
   { START: 0x01, STOP: 0x00 }` plus `BLE_LOG_LINE_MAX = 512` constants to
   `ui/src/constants/ble.ts`.
2. `feat(ble): add pairing + log streaming helpers` — Add `pairDevice`,
   `startLogStreaming`, `stopLogStreaming`, `subscribeLogStream` (native + Web
   parity) to `ui/src/services/ble.ts`, caching the connected `Device` so the
   MTU fallback is Android-only and the Log Stream reassembler buffers ≤512 B.
3. `feat(ui): add log-line reassembler type` — Add
   `ui/src/types/log-line.ts` exposing `parseLogLine` + a tiny
   `LogLineReassembler` that emits one complete UTF-8 line per `\n`, truncated
   at the cap, used by `subscribeLogStream`.
4. `feat(ui): add paired flag to Device model` — Add `paired: boolean` to the
   `Device` interface in `ui/src/types/device.ts` and supply `paired: false`
   at every device-create site, leaving `ConnectionState` unchanged so the
   unused Wi-Fi provisioning flow keeps compiling.
5. `feat(ui): rewrite ConnectionIcons for paired` — Drive the icon row off
   `paired` in `ui/src/components/ConnectionIcons.tsx` (BT green iff paired,
   Wi-Fi present-only iff paired, neither when unpaired) and update its callers
   `DeviceCard` + `DeviceRow` to pass `paired` instead of
   `btState`/`wifiState`.
6. `feat(ui): switch handleConnect to BLE pairing` — Replace the
   `http.fetchHealth` path in `DevicesList.handleConnect`/`handleDisconnect`
   with `ble.pairDevice` / `ble.disconnect` and the §6 teardown order; drop the
   unused `fetchHealth` import.
7. `feat(ui): add LogsSection + useLogStreaming hook` — Add the Settings
   screen Logs section (Paper `Switch` + core `FlatList`, 50ms flush, 1000-line
   FIFO cap, backpressure drop) and slot it between `DeviceCard` and the
   About card in `SettingsScreen.tsx`, gated on `device.paired`.
8. `feat(i18n): add Logs section strings + a11y keys` — Add `logs.*`,
   `common.present`, `nav.toggleLogStreaming`, `logs.viewLabel` to BOTH
   `en.ts` and `fr.ts` and extend the `TranslationDictionary` export so the
   derived `Key` is complete.
9. `test(ui): cover log streaming + icons` — Add Jest specs for
   `pairDevice`/`startLogStreaming`/`stopLogStreaming`/`subscribeLogStream`
   in the inline `ble.test.ts` style, plus hook specs for the 50ms flush + FIFO
   cap + teardown, and component specs for `LogsSection` and `ConnectionIcons`
   a11y.
10. `docs(ui): note ble-plx in libraries table` *(follow-up, out of feature*
    *commit set — listed for traceability)* — Refresh the `ui/AGENTS.md`
    "Available libraries" table to record `react-native-ble-plx@^3.5.1` and the
    other omitted deps; tracked as the §4.11 follow-up.

## 6. E2E Test Plan

Journeys live under `ui/tests/e2e/` (web `Playwright`; android `Maestro`),
extended per the `e2e-feature` skill. The fixtures reflect the pinned on-wire
contract in `feature.md` §2 + `gatt-profile.yaml`:
- Log Control command byte = `0x01` / `0x00`.
- Log Stream notification payload = one UTF-8 `\n`-terminated JSON line ≤
  `min(MTU,512)-3` bytes; over-cap = truncated + `\n`.
- MTU: device advertises a target of 512 and refuses streaming < 256.

Web (`ui/tests/e2e/web/tests/`):

1. `ble-logs-pairing.spec.ts` — open the web app → `Devices openDevices` →
   pick a fake `baby` Bumble peripheral offering the Baby Control service with
   the Log Control + Log Stream characteristics → tap **Connect** → assert BLE
   pairing happened via Web Bluetooth (`requestDevice`) with NO `fetchHealth`
   HTTP hit (Prism mock is no longer expected to serve `/health`); assert BT
   icon green + Wi-Fi icon present in `DeviceCard`.
2. `ble-logs-streaming.spec.ts` — pair → open Settings → Logs section visible
   → tap the switch → `startNotifications` fires on Log Stream → the fake
   peripheral delivers 5 UTF-8 `\n`-terminated lines → assert the `FlatList` in
   the DOM gains 5 rows; toggle off → `stopNotifications` is called; the rows
   persist until disconnect.
3. `ble-logs-overflow.spec.ts` — peripheral floods 2000 small lines in a
   burst → assert the rendered list stays at ≤1000 rows (FIFO eviction) + the
   `Buffer full` hint becomes visible; disconnect mid-stream clears the
   rows + flips the icons.

Android (`ui/tests/e2e/android/flows/`):

- `ble_logs_pairing.yaml` — mirror the web journeys on the Expo Android build;
  the Android flow asserts the `requestMtu(512)` fallback path is exercised
  (the device sets the MTU; the app's request is a fallback no-op if the
  device refused).

Each assertion ties back to a `feature.md` §4 Acceptance Criterion and to the
on-wire contract in `gatt-profile.yaml`. Driven by the `e2e-feature` skill;
`pytest ui/tests/e2e -q` (web) and `maestro test ui/tests/e2e/android` (mobile)
are the entry points.

## 7. Examples

Existing UI patterns and source files this spec references (grounded in the
actual tree, NOT inferred):

- **Settings section pattern.** `ui/src/screens/SettingsScreen.tsx` composes
  the screen from `AppBar`, `SectionLabel`, `M3Card`, `InfoRow`, `M3Divider`,
  `PermissionBanner`, and `DeviceCard`. The new **Logs** section slotted in
  between the `DeviceCard` block (lines 49–80) and the `common.about` `M3Card`
  block (lines 82–91); gated on `device?.paired` (read from
  `useDevicesPanel()`).
- **Icons mapping.** `ui/src/constants/icons.ts` — `ICON_MAP` + `mapIcon`.
  `bluetooth` → `'bluetooth'`, `wifi` → `'wifi'` already exist; the
  green-BT colour decision lives in `ConnectionIcons` (next bullet), not here.
- **Connection-state iconography.**
  `ui/src/components/ConnectionIcons.tsx` — currently renders BT + Wi-Fi
  `Icon`s in a row, colour `state === 'connected' ? t.primary : t.outline`, with
  per-icon `accessibilityLabel={\`Bluetooth \${btState}\`}` /
  `Wi-Fi ${wifiState}`. Consumed by `DeviceCard.tsx` (size 22) and
  `DeviceRow.tsx` (size 18, gap 6). This file's render rules + a11y labels are
  rewritten to drive off `paired`.
- **Device-row trailing actions / connect path.**
  `ui/src/components/DevicesList.tsx` — `handleConnect` (lines 24–39)
  currently calls `http.fetchHealth` and updates `Device.btState`/`wifiState`;
  `handleDisconnect` calls `useConnection().disconnect`. The Connect button
  (`mapIcon('power')`) and Disconnect button (`mapIcon('link off')`) with
  `accessibilityLabel`s `nav.connectDevice` / `nav.disconnectDevice` are the
  entry points the feature rewires to `ble.pairDevice` / `ble.disconnect`.
- **Connection hook + BLE service layer.** `ui/src/hooks/use-connection.ts`
  exposes `{ phase, linkDeviceId, error, connect, disconnect, clearLink,
  isLinkActive }`; it delegates to `ui/src/services/connection-manager.ts`
  (`connect` runs the full Wi-Fi provisioning flow and itself calls
  `http.fetchHealth` on line 78; `disconnect` runs `networkBinding.unbind` +
  `ble.sendCommand(TRANSFER_COMPLETE)` + `ble.disconnect`). The
  `ble` service itself (`ui/src/services/ble.ts`) wraps
  `react-native-ble-plx`'s `BleManager` and exposes `connect`, `disconnect`,
  `sendCommand`, `subscribeStatus`, `subscribeStatusTokens`,
  `readFirmwareRevision`, `writePing`, `isBleSupported`, plus a Web-Bluetooth
  fallback. New Log Control / Log Stream / pair helpers follow this file's
  pattern (`monitorCharacteristicForDevice` for notify,
  `writeCharacteristicWithoutResponseForDevice` for the uint8 opcode write,
  `requestMtu(512)` for the Android-only fallback).
- **BLE constants + payload parsing.** `ui/src/constants/ble.ts` — `BLE_UUIDS`
  currently has 5 UUIDs; the two new ones `…567b` / `…567c` are added.
  `BLE_COMMANDS`, `BLE_PAYLOAD_TOKENS`, `BLE_DEVICE_NAME_PREFIX` unchanged.
  `ui/src/types/ble-payloads.ts` carries Zod `BleNotificationSchema`
  discriminated union + `parseNotification`. The new `LogLine` reassembler is
  NOT a `BleNotificationSchema` token (it's a plain UTF-8 string) — lives in a
  new sibling file `ui/src/types/log-line.ts`.
- **Device type model.** `ui/src/types/device.ts` — `Device`, `Transport`,
  `ConnectionState = 'connected' | 'disconnected'` (UNCHANGED),
  `ConnectionPhase`, `LinkState`, `DeviceStatus`, `UploadResult`. The feature
  ADDS `paired: boolean` to `Device`; the union is preserved.
- **Devices panel + state mutator.**
  `ui/src/contexts/DevicesContext.ts` exposes `{ openDevices, devices,
  selectedDevice, setSelectedDevice, addDevice, removeDevice, updateDevice }`
  via `useDevicesPanel()`. `updateDevice(deviceId, Partial<Device>)` is the
  mutator `handleConnect`/`handleDisconnect` use to flip `paired`,
  `btState`, `wifiState`, `connected`.
- **Localization.** `ui/src/contexts/LocaleContext.tsx` exposes
  `{ locale, setLocale, t }`; dictionaries live in
  `ui/src/i18n/translations/en.ts` + `fr.ts`, typed via the
  `TranslationDictionary` interface exported from `en.ts` and the `Key`
  derivation (recursive dotted-path union) in
  `ui/src/i18n/translations/index.ts`. New Logs strings must land in all three
  (the value literal in `en.ts`, mirrored in `fr.ts`, AND the `TranslationDictionary`
  type in `en.ts`). `common.paired` already exists; `common.present` is new.
- **Test convention.** `ui/src/services/__tests__/ble.test.ts` is the only
  existing service unit test in `ui/src/` and the style to mirror: inline
  `jest.mock('react-native-ble-plx', () => { … return { BleManager, State,
  Subscription, Device, __mocks: {...} } })`, then `import * as blePlxMock
  from 'react-native-ble-plx'` and pull per-method jest.Mocks off
  `(blePlxMock as any).__mocks`. There is NO `__mocks__/` directory and no
  shared BLE mock utility — new Log Control / Log Stream tests extend the
  same inline-mock factory.
- **E2E.** Web E2E specs live under `ui/tests/e2e/web/tests/`
  (Playwright; `device-connectivity-bluetooth.spec.ts` exists as a precedent
  for the BLE-discovery/pairing journey). Android E2E lives under
  `ui/tests/e2e/android/flows/*.yaml` (Maestro). The §6 plan extends these.