import { test, expect, type Page } from '@playwright/test';
import {
  installProvisioningBluetoothStub,
  addBleDeviceAndOpenSettings,
} from './helpers/provisioning-stub';

/**
 * Wi-Fi provisioning is a MANUAL FALLBACK inside the connection modal, never a
 * Settings section of its own and never an automatic step.
 *
 * Wi-Fi belongs to Wi-Fi mode alone, so pairing over Bluetooth must not lead
 * anywhere near it — mounting the form is what writes `SCAN_WIFI`, and it used
 * to sit in Settings for any BLE-connected Low device. It now appears only
 * inside the modal, and only once the user has picked High AND the automatic
 * route there (`SWITCH:wifi` over stored credentials on web; the device hotspot
 * on Android) has failed.
 *
 * Hence `failSwitch` + `exclusiveHttp` on every stub here: `failSwitch` makes
 * the automatic route fail, and `exclusiveHttp` is what makes that failure
 * real — without it `GET /status` would answer while the device is still on
 * BLE and the STA confirm would adopt the device as High, form never needed.
 */
const installStub = (page: Page, opts: { failConnect?: boolean } = {}) =>
  installProvisioningBluetoothStub(page, { ...opts, failSwitch: true, exclusiveHttp: true });

const SETUP_TITLE = 'Set up Wi-Fi';
const SWITCH_FAILED = 'Could not switch connection mode. The device kept its current mode.';

/** Ask for High and wait for the automatic route to give up inside the modal. */
async function requestHighAndFail(page: Page) {
  await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({ timeout: 10000 });
  await page.getByLabel('Rejoin network', { exact: true }).click();
  await expect(page.getByText(SWITCH_FAILED)).toBeVisible({ timeout: 20000 });
}

test.describe('Connection modal — manual Wi-Fi fallback', () => {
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

  test('the modal narrates the attempt, then offers the form when it fails', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText(SETUP_TITLE)).toHaveCount(0);

    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await page.getByLabel('Rejoin network', { exact: true }).click();

    // The modal is the single progress surface: the whole route is listed, so
    // the user can see which leg is running and which one later breaks.
    await expect(page.getByText('Switching to Wi-Fi…')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Asking the device to switch')).toBeVisible();
    await expect(page.getByText('Starting Wi-Fi on the device')).toBeVisible();
    await expect(page.getByText('Checking the connection')).toBeVisible();
    // Web is STA-only — a browser cannot join a SoftAP, so that row never exists.
    await expect(page.getByText('Joining the device hotspot')).toHaveCount(0);

    await expect(page.getByText(SWITCH_FAILED)).toBeVisible({ timeout: 20000 });
    // Web has no hotspot to retry, so home Wi-Fi is the only automatic route left.
    await expect(page.getByLabel('Retry hotspot')).toHaveCount(0);
    await expect(page.getByLabel('Use home Wi-Fi')).toBeVisible();

    // …and the manual form, in the same modal — Settings never grows a section.
    await expect(page.getByText(SETUP_TITLE)).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 10000 });
    await page.getByLabel('Select a network').click();
    await page.getByLabel('HomeNet', { exact: true }).click();
    await page.getByLabel('Password', { exact: true }).fill('secret');
    await page.getByLabel('Connect', { exact: true }).click();

    // Reaching High resolves the switch, so the modal closes itself.
    await expect(page.getByText(SETUP_TITLE)).toBeHidden({ timeout: 15000 });
    await expect(page.getByText('Switching to Wi-Fi…')).toHaveCount(0);
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 15000 });
  });

  test('WIFI_FAILED keeps the modal open and rescans networks', async ({ page }) => {
    await installStub(page, { failConnect: true });
    await addBleDeviceAndOpenSettings(page);
    await requestHighAndFail(page);

    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 10000 });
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
    await requestHighAndFail(page);
    await expect(page.getByText(SETUP_TITLE)).toBeVisible({ timeout: 10000 });

    await page.getByLabel('Cancel', { exact: true }).click();

    await expect(page.getByText(SETUP_TITLE)).toBeHidden({ timeout: 10000 });
    await expect(page.getByText(SWITCH_FAILED)).toHaveCount(0);
    // Back to the picker, which is usable again for a retry.
    await expect(page.getByLabel('Rejoin network', { exact: true })).toBeVisible();
  });
});
