import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
} from './helpers/provisioning-stub';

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
 * after the switch, the POST must change what the next GET returns). Hence the
 * shared stub in `exclusiveHttp` mode: one closure backs both wire surfaces,
 * so the HTTP surface exists ONLY while Wi-Fi is the active transport and the
 * `POST /transport` that ends High also kills what answers next — the
 * exclusivity invariant Prism structurally cannot express.
 */
const installStub = (page: Page, opts: { failSwitch?: boolean } = {}) =>
  installProvisioningBluetoothStub(page, { ...opts, exclusiveHttp: true });

/** The picker's segments (Paper SegmentedButtons → aria-label on web). */
const lowSegment = (page: Page) => page.getByLabel('Low energy', { exact: true });
const highSegment = (page: Page) => page.getByLabel('High energy', { exact: true });

test.describe('Settings energy-mode switch (web, STA-only)', () => {
  test('Low → High over SWITCH:wifi, then High → Low over POST /transport', async ({ page }) => {
    await installStub(page);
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
    await installStub(page, { failSwitch: true });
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
