import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
  startDeviceHttpServer,
  type DeviceHttpServer,
} from './helpers/provisioning-stub';

/**
 * The Wi-Fi → Bluetooth switch is NOT offered on web, and issues nothing.
 *
 * Web Bluetooth has no reconnect-by-address, so the switch back to Bluetooth
 * cannot complete in the browser (it works in the mobile app). The picker
 * disables the Bluetooth segment while the device is on Wi-Fi. This spec is the
 * regression guard for that: it runs the device HTTP surface as a REAL server
 * on the Playwright host (so any request the app makes is actually observable),
 * and asserts that trying to select Bluetooth from Wi-Fi neither switches nor
 * puts a single `/bluetooth` request on the wire. If someone re-enables the web
 * switch, the empty request log fails.
 */
const bluetoothSegment = (page: Page) => page.getByLabel('Bluetooth', { exact: true });

async function reachWifi(page: Page) {
  await addBleDeviceAndOpenSettings(page);
  await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({ timeout: 10000 });
  await joinHomeNetwork(page);
  await expect(page.getByText('Switching to Wi-Fi…')).toHaveCount(0, { timeout: 20000 });
  await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 30000 });
}

test.describe('Wi-Fi → Bluetooth is disabled on web', () => {
  let device: DeviceHttpServer;

  test.beforeEach(async () => {
    device = await startDeviceHttpServer({ preflight: 'ok' });
  });
  test.afterEach(async ({ page }) => {
    // Release the browser's event stream and keep-alive connections before
    // waiting for this test-owned HTTP server to finish closing.
    await page.close();
    await device.close();
  });

  test('selecting Bluetooth from Wi-Fi does nothing and sends no request', async ({ page }) => {
    const { requests } = device;
    await installProvisioningBluetoothStub(page, {
      exclusiveHttp: true,
      httpVia: 'network',
      staIp: device.address,
    });
    await reachWifi(page);

    // The switch is explained as unavailable, and the (now impossible) swap
    // hint is gone.
    await expect(page.getByText('Switching back to Bluetooth', { exact: false })).toBeVisible();
    await expect(page.getByText('switch to Bluetooth first', { exact: false })).toHaveCount(0);

    // Force past Playwright's actionability check — a disabled segment must be
    // inert even when clicked directly.
    await bluetoothSegment(page).click({ force: true });

    // No switch: still on Wi-Fi, no progress modal, no failure copy.
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible();
    await expect(page.getByLabel('Bluetooth Connected')).toHaveCount(0);
    await expect(page.getByText('Switching to Bluetooth…')).toHaveCount(0);
    await expect(page.getByText('Could not switch connection mode', { exact: false })).toHaveCount(
      0,
    );

    // And nothing left the browser for the device's /bluetooth route.
    expect(requests.filter((r) => r.path === '/bluetooth')).toEqual([]);
  });
});
