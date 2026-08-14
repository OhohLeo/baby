import { test, expect, type Page } from '@playwright/test';
import {
  installProvisioningBluetoothStub,
  addBleDeviceAndOpenSettings,
} from './helpers/provisioning-stub';

/**
 * Wi-Fi provisioning is THE way onto a network, and it lives inside the
 * connection modal — never a Settings section of its own.
 *
 * The device stores no credentials, so there is nothing to "rejoin": every join
 * is a scan, a choice and a password. This used to be a manual fallback reached
 * only by letting an automatic `SWITCH:wifi` fail first, which meant the
 * ordinary way to join a network was to watch the app report an error. That
 * opcode is now refused by the firmware and the app no longer sends it.
 *
 * What has NOT changed is the regression this file was written for: mounting
 * the form is what writes `SCAN_WIFI`, and Bluetooth pairing alone must never
 * lead there. `exclusiveHttp` keeps that honest — without it `GET /status`
 * would answer while the device is still on BLE.
 */
const installStub = (page: Page, opts: { failConnect?: boolean } = {}) =>
  installProvisioningBluetoothStub(page, { ...opts, exclusiveHttp: true });

const SETUP_TITLE = 'Set up Wi-Fi';
const SWITCH_FAILED = 'Could not switch connection mode. The device kept its current mode.';

/** Ask for the household network and wait for the scan to come back. */
async function requestNetwork(page: Page) {
  await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({ timeout: 10000 });
  await page.getByLabel('Rejoin network', { exact: true }).click();
  await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 20000 });
}

test.describe('Connection modal — Wi-Fi provisioning', () => {
  test('a freshly paired BLE device offers no Wi-Fi surface at all', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);

    // THE regression: Bluetooth pairing alone must not scan, join, or even
    // offer Wi-Fi. The connection picker is on screen; the modal is not.
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByText('Switching to Wi-Fi…')).toHaveCount(0);
    await expect(page.getByText(SETUP_TITLE)).toHaveCount(0);
    await expect(page.getByLabel('Select a network')).toHaveCount(0);
  });

  test('picking the network mode scans straight away and joins without an error first', async ({
    page,
  }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText(SETUP_TITLE)).toHaveCount(0);

    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await page.getByLabel('Rejoin network', { exact: true }).click();

    // The modal is the single progress surface, and the scan is the FIRST leg —
    // no request-and-fail before it.
    await expect(page.getByText('Switching to Wi-Fi…')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Looking for networks')).toBeVisible();
    await expect(page.getByText('Choose a network')).toBeVisible();
    await expect(page.getByText('Asking the device to switch')).toBeVisible();
    await expect(page.getByText('Checking the connection')).toBeVisible();
    // Web is STA-only — a browser cannot join a SoftAP, so that row never exists.
    await expect(page.getByText('Joining the device hotspot')).toHaveCount(0);

    // The form is there from the start, not after a failure.
    await expect(page.getByText(SETUP_TITLE)).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(SWITCH_FAILED)).toHaveCount(0);

    await page.getByLabel('Select a network').click();
    await page.getByLabel('HomeNet', { exact: true }).click();
    await page.getByLabel('Password', { exact: true }).fill('secret');
    await page.getByLabel('Connect', { exact: true }).click();

    // Reaching Wi-Fi resolves the switch, so the modal closes itself.
    await expect(page.getByText(SETUP_TITLE)).toBeHidden({ timeout: 15000 });
    await expect(page.getByText('Switching to Wi-Fi…')).toHaveCount(0);
    await expect(page.getByText(SWITCH_FAILED)).toHaveCount(0);
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 15000 });
  });

  test('WIFI_FAILED keeps the modal open and rescans networks', async ({ page }) => {
    await installStub(page, { failConnect: true });
    await addBleDeviceAndOpenSettings(page);
    await requestNetwork(page);

    await page.getByLabel('Select a network').click();
    await page.getByLabel('HomeNet', { exact: true }).click();
    await page.getByLabel('Password', { exact: true }).fill('wrong');
    await page.getByLabel('Connect', { exact: true }).click();

    // Failure must not paint a connected SoftAP IP — the switch is still
    // unresolved, so the modal stays and the auto-rescan repopulates the picker.
    await expect(page.getByText(SETUP_TITLE)).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('192.168.4.1')).toHaveCount(0);
  });

  test('cancel abandons the attempt and closes the modal', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await requestNetwork(page);

    await page.getByLabel('Cancel', { exact: true }).click();

    await expect(page.getByText(SETUP_TITLE)).toBeHidden({ timeout: 10000 });
    await expect(page.getByText(SWITCH_FAILED)).toHaveCount(0);
    // Back to the picker, which is usable again for a retry.
    await expect(page.getByLabel('Rejoin network', { exact: true })).toBeVisible();
  });
});
