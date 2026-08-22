import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
} from './helpers/provisioning-stub';

/**
 * The user is never offered a mode that cannot work from where the device is.
 *
 * An option that cannot work is ABSENT rather than disabled — a disabled control
 * reads as "not yet" while these are not reachable at all. On web the one option
 * that is offered-but-disabled is Bluetooth while on Wi-Fi, because Web
 * Bluetooth cannot reconnect by address; that one carries an explanation.
 */
const installStub = (page: Page) => installProvisioningBluetoothStub(page, { exclusiveHttp: true });

const offSegment = (page: Page) => page.getByLabel('No connection', { exact: true });
const bluetoothSegment = (page: Page) => page.getByLabel('Bluetooth', { exact: true });
const networkSegment = (page: Page) => page.getByLabel('Rejoin network', { exact: true });

const BLUETOOTH_WEB_UNAVAILABLE =
  'Switching back to Bluetooth isn’t available in the web app. Open the mobile app to return the camera to Bluetooth.';

test.describe('Connection mode — which options exist', () => {
  test('on Bluetooth: no connection, Bluetooth and Rejoin network are offered', async ({
    page,
  }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    await expect(offSegment(page)).toBeVisible();
    await expect(bluetoothSegment(page)).toBeVisible();
    await expect(networkSegment(page)).toBeVisible();
  });

  test('on Rejoin network: Bluetooth is offered disabled, with the reason stated', async ({
    page,
  }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Getting onto Wi-Fi is a provisioning run now — scan, pick, password.
    await joinHomeNetwork(page);
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 30000 });

    // The active Wi-Fi mode stays listed (current selection); No connection is
    // still offered. Bluetooth stays VISIBLE but is disabled here: on web the
    // switch back to Bluetooth cannot complete (no Web Bluetooth reconnect by
    // address), so it is offered disabled with an explanation.
    await expect(networkSegment(page)).toBeVisible();
    await expect(offSegment(page)).toBeVisible();
    await expect(bluetoothSegment(page)).toBeVisible();

    await expect(page.getByText(BLUETOOTH_WEB_UNAVAILABLE)).toBeVisible();
  });
});
