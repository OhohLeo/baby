import { expect, test } from '@playwright/test';
import {
  addWifiDevice,
  batteryCommands,
  chargingLabel,
  emitBattery,
  refreshBattery,
} from '../helpers/battery-device';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
} from '../helpers/provisioning-stub';

test.describe('Battery initial reading', () => {
  test('shows the real Prism HTTP snapshot as estimated level, volts and charging', async ({
    page,
  }) => {
    // No HTTP battery mock here: Prism serves the checked-in OpenAPI example.
    await addWifiDevice(page);
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
    await expect(refreshBattery(page)).toBeEnabled();
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible();
    await page.screenshot({ path: '/tmp/baby-battery-ui.png', fullPage: true });
  });

  test('Bluetooth has the same units and explicitly estimated percentage', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { batteryToken: 'BATTERY:3920,72,C' });
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
    await expect.poll(() => batteryCommands(page)).toHaveLength(1);

    await page.getByLabel('Français', { exact: true }).click();
    await expect(
      page.getByLabel('Batterie ≈ 72 % · 3,92 V · Charge probable', { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel('Actualiser la batterie', { exact: true })).toBeEnabled();
    await emitBattery(page, 'BATTERY:3920,72,U');
    await expect(
      page.getByLabel('Batterie ≈ 72 % · 3,92 V · État de charge indéterminé', { exact: true }),
    ).toBeVisible();
    await emitBattery(page, 'BATTERY:4000,80,N');
    await expect(
      page.getByLabel('Batterie ≈ 80 % · 4,00 V · Probablement hors charge', { exact: true }),
    ).toBeVisible();
  });
});
