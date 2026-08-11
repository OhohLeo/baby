import { test, expect } from '@playwright/test';
import {
  installProvisioningBluetoothStub,
  addBleDeviceAndOpenSettings,
} from './helpers/provisioning-stub';

test.describe('Settings Wi-Fi provisioning (v2)', () => {
  test('shows Set up Wi-Fi on Settings and completes Station connect', async ({ page }) => {
    await installProvisioningBluetoothStub(page);
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Set up Wi-Fi')).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByText('Choose a network for this device', { exact: false }),
    ).toBeVisible();

    // exclusive-energy-modes transparency: provisioning IS a switch to High.
    await expect(
      page.getByText('Setting up Wi-Fi switches the device to High energy.'),
    ).toBeVisible();

    // SoftAP is opt-in — never auto-started; CTA is present beside the Station form.
    await expect(page.getByLabel('Use device hotspot')).toBeVisible({ timeout: 10000 });

    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 10000 });
    await page.getByLabel('Select a network').click();
    await page.getByText('HomeNet', { exact: true }).click();
    await page.getByLabel('Password', { exact: true }).fill('secret');
    await page.getByLabel('Connect', { exact: true }).click();

    await expect(page.getByText('Set up Wi-Fi')).toBeHidden({ timeout: 15000 });
  });

  test('WIFI_FAILED keeps Set up Wi-Fi mounted and rescans networks', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { failConnect: true });
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Set up Wi-Fi')).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 10000 });
    await page.getByLabel('Select a network').click();
    await page.getByText('HomeNet', { exact: true }).click();
    await page.getByLabel('Password', { exact: true }).fill('wrong');
    await page.getByLabel('Connect', { exact: true }).click();

    // Failure must not paint a connected SoftAP IP — WifiSetup stays mounted
    // and the auto-rescan repopulates the network picker.
    await expect(page.getByText('Set up Wi-Fi')).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Select a network')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('192.168.4.1')).toHaveCount(0);
  });
});
