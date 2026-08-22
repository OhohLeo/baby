import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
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
const installStub = (page: Page, opts: { failSleep?: boolean } = {}) =>
  installProvisioningBluetoothStub(page, { ...opts, exclusiveHttp: true });

/** Picker segments (Paper SegmentedButtons → aria-label on web). */
const offSegment = (page: Page) => page.getByLabel('No connection', { exact: true });
const bluetoothSegment = (page: Page) => page.getByLabel('Bluetooth', { exact: true });

/** Exactly one connection glyph is ever visible — the single-glyph rule. */
async function expectOnlyGlyph(page: Page, visible: 'Bluetooth Connected' | 'Wi-Fi Connected') {
  const hidden = visible === 'Bluetooth Connected' ? 'Wi-Fi Connected' : 'Bluetooth Connected';
  await expect(page.getByLabel(visible).first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByLabel(hidden)).toHaveCount(0);
}

test.describe('Connection mode — transitions reachable on web', () => {
  test('Bluetooth → Rejoin network; the return to Bluetooth is disabled on web', async ({
    page,
  }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await expectOnlyGlyph(page, 'Bluetooth Connected');

    // Bluetooth → network: a full provisioning run. The device stores no
    // credentials, so the segment opens a scan, the user picks a network and
    // enters a password, and CONNECT: does the join.
    //
    // The modal's TRANSIENT progress rows are deliberately not asserted on the
    // happy path: the stub answers inside the same microtask chain as the
    // write, so React batches the tail of the switch into one commit and the
    // in-flight rows may never paint. What must hold is the OUTCOME.
    await joinHomeNetwork(page);
    await expect(page.getByText('Switching to Wi-Fi…')).toHaveCount(0, { timeout: 20000 });
    await expectOnlyGlyph(page, 'Wi-Fi Connected');
    await expect(page.getByText('IP address', { exact: true })).toBeVisible({ timeout: 10000 });

    // Network → Bluetooth is NOT reachable on web: Web Bluetooth cannot
    // reconnect by address to complete the switch, so the segment is disabled
    // with an explanation and a forced click is inert. (The mobile app does the
    // round-trip; that path is covered by the Android/bleak e2e.)
    await expect(page.getByText('Switching back to Bluetooth', { exact: false })).toBeVisible();
    await bluetoothSegment(page).click({ force: true });
    await expectOnlyGlyph(page, 'Wi-Fi Connected');
    await expect(page.getByText('Switching to Bluetooth…')).toHaveCount(0);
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

  test('reconnecting over Bluetooth after a sleep leaves the mode on Bluetooth, not None', async ({
    page,
  }) => {
    // REGRESSION. `switchToOff` persists `connectionMode: 'off'`, and
    // `connectionModeOf` returns a stored mode before anything else — so
    // nothing used to write `'bluetooth'` back on a plain reconnect. The device
    // came back, the tile painted the Bluetooth glyph and the heartbeat ran,
    // and the picker still read "No connection" forever (it survives a
    // relaunch, too). Pressing Bluetooth could not fix it either: that path
    // POSTed to `device.ip`, which is cleared when a device sleeps.
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    await offSegment(page).click();
    await expect(page.getByLabel('Sleeping (deep sleep)').first()).toBeVisible({ timeout: 20000 });

    // Wake it the way a user does — from the devices sheet, not the picker
    // (every segment is disabled while the device is asleep: no radio to ask).
    // Tapping the row IS the reconnect: `DevicesList.handleSelect` calls
    // `connectDeviceWithSnackbar` whenever the row is not already linked, and
    // `DevicesSheet.handleSelect` closes the sheet on its way out — so there is
    // nothing to dismiss afterwards.
    //
    // `.last()`, not `.first()`: the name also appears on the Settings device
    // card BEHIND the modal, and clicking that one hits the scrim instead. The
    // sheet is the last thing `AppShell` renders, so its row is the last match.
    await page.getByLabel('Devices', { exact: true }).click();
    await page.getByText('baby-001').last().click();

    // A proven BLE pair IS Bluetooth mode: the glyph and the picker must agree.
    // Before the fix the glyph said Bluetooth while the picker still said
    // "No connection" — the exact split the bug report described.
    await expectOnlyGlyph(page, 'Bluetooth Connected');
    await expect(page.getByLabel('Sleeping (deep sleep)')).toHaveCount(0);

    // The picker's caption names the live mode (the segments are icon-only, and
    // react-native-web drops `aria-checked` for their `role="button"`). This
    // text IS the bug symptom: it read "No connection" for a device that was
    // pairing, pinging and painting the Bluetooth glyph.
    await expect(page.getByText('Bluetooth', { exact: true }).first()).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByText('No connection', { exact: true })).toHaveCount(0);
  });

  test('Rejoin network → No connection sleeps over POST /sleep, without going via Bluetooth', async ({
    page,
  }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    await joinHomeNetwork(page);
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
