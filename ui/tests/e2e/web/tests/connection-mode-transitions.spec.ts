import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
} from './helpers/provisioning-stub';

/**
 * Every connection-mode transition the WEB app can perform.
 *
 * WHY WEB CARRIES THIS. No phone is available for this feature, so Playwright is
 * the gate rather than a companion to Maestro. That is not a full substitute and
 * the boundary is worth stating: `isLocalNetworkJoinSupported()` is false in a
 * browser, so **Direct connection is unreachable here by construction** — a
 * browser cannot join a SoftAP. Web therefore covers the whole
 * `no connection ⇄ Bluetooth ⇄ Rejoin network` triangle, which is every
 * transition the web app can perform, and the hotspot journeys stay hardware
 * territory (`tests/e2e/android/flows/wifi-ap-*.yaml`).
 *
 * The stub runs in `exclusiveHttp` mode so the HTTP surface exists only while a
 * Wi-Fi transport is active — the exclusivity invariant Prism structurally
 * cannot express, and the thing that makes these transitions real rather than
 * a sequence of independent assertions.
 */
const installStub = (page: Page, opts: { failSwitch?: boolean; failSleep?: boolean } = {}) =>
  installProvisioningBluetoothStub(page, { ...opts, exclusiveHttp: true });

/** Picker segments (Paper SegmentedButtons → aria-label on web). */
const offSegment = (page: Page) => page.getByLabel('No connection', { exact: true });
const bluetoothSegment = (page: Page) => page.getByLabel('Bluetooth', { exact: true });
const networkSegment = (page: Page) => page.getByLabel('Rejoin network', { exact: true });

/** Exactly one connection glyph is ever visible — the single-glyph rule. */
async function expectOnlyGlyph(page: Page, visible: 'Bluetooth Connected' | 'Wi-Fi Connected') {
  const hidden = visible === 'Bluetooth Connected' ? 'Wi-Fi Connected' : 'Bluetooth Connected';
  await expect(page.getByLabel(visible).first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByLabel(hidden)).toHaveCount(0);
}

test.describe('Connection mode — transitions reachable on web', () => {
  test('Bluetooth → Rejoin network → Bluetooth round-trips', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await expectOnlyGlyph(page, 'Bluetooth Connected');

    // Bluetooth → network: SWITCH:wifi over BLE, then the STA confirm over HTTP.
    //
    // The modal's TRANSIENT progress rows are deliberately not asserted on the
    // happy path: the stub answers inside the same microtask chain as the
    // write, so React batches the whole switch into one commit and the in-flight
    // rows may never paint. What must hold is the OUTCOME.
    await networkSegment(page).click();
    await expect(page.getByText('Switching to Wi-Fi…')).toHaveCount(0, { timeout: 20000 });
    await expectOnlyGlyph(page, 'Wi-Fi Connected');
    await expect(page.getByText('IP address', { exact: true })).toBeVisible({ timeout: 10000 });

    // Network → Bluetooth: POST /transport {"transport":"ble"} kills the HTTP
    // surface, then the bounded BLE reconnect brings the session back.
    await bluetoothSegment(page).click();
    await expectOnlyGlyph(page, 'Bluetooth Connected');
    await expect(page.getByText('Switching to Bluetooth…')).toHaveCount(0);
    await expect(page.getByText('Could not switch connection mode', { exact: false })).toHaveCount(
      0,
    );
    await expect(page.getByText('Device name', { exact: true })).toBeVisible({ timeout: 10000 });
  });

  test('Bluetooth → No connection sleeps the device over BLE', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Writes the BLE SLEEP opcode; the device answers GOING_TO_SLEEP and drops
    // the link. This is the affordance ble-heartbeat-deep-sleep-status shipped
    // the opcode for and deliberately left without a control.
    await offSegment(page).click();

    // The sleeping presentation, and the notification the session hook records.
    await expect(page.getByLabel('Sleeping (deep sleep)').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel('Open notifications')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Could not switch connection mode', { exact: false })).toHaveCount(
      0,
    );
  });

  test('Rejoin network → No connection sleeps over POST /sleep, without going via Bluetooth', async ({
    page,
  }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    await networkSegment(page).click();
    await expectOnlyGlyph(page, 'Wi-Fi Connected');

    // The whole point of implementing POST /sleep: no detour back to Bluetooth
    // first. The device acknowledges before its radios go down, so the 200
    // settles the call and the surface dying afterwards is success.
    await offSegment(page).click();

    await expect(page.getByLabel('Wi-Fi Connected')).toHaveCount(0, { timeout: 20000 });
    await expect(page.getByText('Could not switch connection mode', { exact: false })).toHaveCount(
      0,
    );
  });
});
