import { expect, test } from '@playwright/test';
import {
  addWifiDevice,
  batteryBadge,
  batteryCommands,
  chargingLabel,
  emitBattery,
} from '../helpers/battery-device';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
} from '../helpers/provisioning-stub';

test.describe('Battery initial reading', () => {
  test('shows the real Prism HTTP snapshot as an estimated level with a charging arrow', async ({
    page,
  }) => {
    // No HTTP battery mock here: Prism serves the checked-in OpenAPI example.
    await addWifiDevice(page);
    const badge = page.getByLabel(chargingLabel, { exact: true });
    await expect(badge).toBeVisible();
    await expect(badge.getByText('72%', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible();
    await page.screenshot({ path: '/tmp/baby-battery-ui.png', fullPage: true });
  });

  test('Bluetooth shows the same badge and localized probable states', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { batteryToken: 'BATTERY:3920,72,C' });
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
    await expect.poll(() => batteryCommands(page)).toHaveLength(1);

    await page.getByLabel('Français', { exact: true }).click();
    const charging = page.getByLabel('Batterie 72 %, charge probable', { exact: true });
    await expect(charging).toBeVisible();
    await expect(charging.getByText('72 %', { exact: true })).toBeVisible();
    await emitBattery(page, 'BATTERY:3920,72,U');
    await expect(
      page.getByLabel('Batterie 72 %, état de charge indéterminé', { exact: true }),
    ).toBeVisible();
    await emitBattery(page, 'BATTERY:4000,80,N');
    await expect(
      page.getByLabel('Batterie 80 %, décharge probable', { exact: true }),
    ).toBeVisible();
    await expect(batteryBadge(page)).toHaveCount(1);
  });
});
