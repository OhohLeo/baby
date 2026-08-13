import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
} from './helpers/provisioning-stub';

/**
 * Energy-mode switching on the WEB app (exclusive-energy-modes).
 *
 * Web flow under test: a Low device added over (stubbed) Web Bluetooth →
 * Settings shows the Connection mode picker → High is STA-ONLY (a browser cannot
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
const bluetoothSegment = (page: Page) => page.getByLabel('Bluetooth', { exact: true });
const networkSegment = (page: Page) => page.getByLabel('Rejoin network', { exact: true });

test.describe('Settings connection-mode switch (web, STA-only)', () => {
  test('Low → High over SWITCH:wifi, then High → Low over POST /transport', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);

    // A BLE-added device starts Low: the picker renders both segments, and the
    // single-glyph rule shows Bluetooth only.
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await expect(bluetoothSegment(page)).toBeVisible();
    await expect(networkSegment(page)).toBeVisible();
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Wi-Fi Connected')).toHaveCount(0);
    // …and no Wi-Fi surface: pairing over Bluetooth never offers provisioning.
    await expect(page.getByText('Set up Wi-Fi')).toHaveCount(0);

    // Web is STA-only: selecting High must go straight to SWITCH:wifi — the
    // hotspot route does not exist here, so neither does its retry.
    //
    // The modal's TRANSIENT progress states are deliberately not asserted on
    // the happy path: the stub answers inside the same microtask chain as the
    // write, so React batches the whole switch into one commit and the
    // in-flight rows may never be painted at all. The failure journey below
    // (and the hardware Maestro flow, where the radio takes real time) is
    // where the step list is asserted. What must hold here is the OUTCOME.
    await networkSegment(page).click();

    // Stub: SWITCHING:wifi → CONNECTED:STA → WIFI_READY → TRANSPORT:wifi_sta,
    // and /status starts answering. The switch resolves into High, the modal
    // closes itself, and Settings shows a single Wi-Fi glyph.
    await expect(page.getByText('Switching to Wi-Fi…')).toHaveCount(0, { timeout: 20000 });
    await expect(page.getByText('Joining the device hotspot')).toHaveCount(0);
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel('Bluetooth Connected')).toHaveCount(0);
    // The automatic route worked, so the manual form was never needed.
    await expect(page.getByText('Set up Wi-Fi')).toHaveCount(0);
    // The result of the connection now has its own read-only section.
    await expect(page.getByText('IP address', { exact: true })).toBeVisible({ timeout: 10000 });

    // High → Low: POST /transport {"transport":"ble"} (stub answers 200
    // switching and kills the HTTP surface), then the BLE reconnect brings the
    // session back. Picker lands on Low, single Bluetooth glyph again.
    await bluetoothSegment(page).click();
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByLabel('Wi-Fi Connected')).toHaveCount(0);
    await expect(page.getByText('Switching to Bluetooth…')).toHaveCount(0);
    await expect(page.getByText('Could not switch connection mode', { exact: false })).toHaveCount(
      0,
    );
    // …and the section flips to the Bluetooth side of the same readout.
    await expect(page.getByText('Device name', { exact: true })).toBeVisible({ timeout: 10000 });
  });

  test('SWITCH_FAILED:wifi fails the modal in place and the device stays Low', async ({ page }) => {
    await installStub(page, { failSwitch: true });
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await networkSegment(page).click();

    // Device answers SWITCHING:wifi then SWITCH_FAILED:wifi (no stored creds).
    // The modal stays open on the row that broke; web is STA-only, so there is
    // no hotspot retry, and the device stays Low behind it.
    await expect(
      page.getByText('Could not switch connection mode. The device kept its current mode.'),
    ).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel('Retry hotspot')).toHaveCount(0);
    await expect(page.getByLabel('Wi-Fi Connected')).toHaveCount(0);
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible();

    // A failed High switch is what puts the manual Wi-Fi form on screen — the
    // automatic route is out of moves, so picking a network by hand is left.
    await expect(page.getByText('Set up Wi-Fi')).toBeVisible({ timeout: 10000 });

    // Cancel abandons the attempt entirely: modal gone, picker usable again.
    await page.getByLabel('Cancel', { exact: true }).click();
    await expect(
      page.getByText('Could not switch connection mode. The device kept its current mode.'),
    ).toHaveCount(0);
    await expect(page.getByText('Set up Wi-Fi')).toHaveCount(0);
    await expect(networkSegment(page)).toBeVisible();
  });
});
