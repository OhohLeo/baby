import { expect, test } from '@playwright/test';
import {
  CHARGING,
  batteryCommands,
  chargingLabel,
  emitBattery,
  fullLabel,
  refreshBattery,
  routeBattery,
  undeterminedLabel,
} from '../helpers/battery-device';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
} from '../helpers/provisioning-stub';

for (const transport of ['Bluetooth', 'Wi-Fi'] as const) {
  test(`Battery ${transport}: live estimates, manual refresh and capture remain usable`, async ({
    page,
  }) => {
    await installProvisioningBluetoothStub(page, {
      batteryToken: 'BATTERY:3920,72,C',
      exclusiveHttp: true,
    });
    const http = await routeBattery(page);
    await addBleDeviceAndOpenSettings(page);
    if (transport === 'Wi-Fi') await joinHomeNetwork(page);
    await expect(page.getByLabel(`${transport} Connected`).first()).toBeVisible();
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();

    // Ambiguous charge evidence preserves valid voltage and percentage on
    // either event transport, instead of inventing an unavailable reading.
    await emitBattery(page, 'BATTERY:3920,72,U');
    await expect(page.getByLabel(undeterminedLabel, { exact: true })).toBeVisible();

    await emitBattery(page, 'BATTERY:4200,100,F');
    await expect(page.getByLabel(fullLabel, { exact: true })).toBeVisible();
    await emitBattery(page, 'BATTERY:4000,80,N');
    await expect(
      page.getByLabel('Battery ≈ 80% · 4.00 V · Likely not charging', { exact: true }),
    ).toBeVisible();

    const bleReads = (await batteryCommands(page)).length;
    const httpReads = http.reads();
    await refreshBattery(page).click();
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
    await expect(refreshBattery(page)).toBeEnabled();
    expect((await batteryCommands(page)).length - bleReads).toBe(transport === 'Bluetooth' ? 1 : 0);
    expect(http.reads() - httpReads).toBe(transport === 'Wi-Fi' ? 1 : 0);

    // The requested HTTP JSON snapshot and Bluetooth token share the same
    // numeric-unknown form, as well as the live event paths exercised above.
    http.reply({ ...CHARGING, charge_state: 'unknown' });
    await page.evaluate(() => window.__batteryDevice.setReply('BATTERY:3920,72,U'));
    await refreshBattery(page).click();
    await expect(page.getByLabel(undeterminedLabel, { exact: true })).toBeVisible();
    await expect(refreshBattery(page)).toBeEnabled();

    await page.getByLabel('Photos', { exact: true }).click();
    await page.getByLabel('Take a photo', { exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__batteryDevice.captures)).toBe(1);
    await expect(page.getByLabel('Take a photo', { exact: true })).toBeEnabled();
  });
}
