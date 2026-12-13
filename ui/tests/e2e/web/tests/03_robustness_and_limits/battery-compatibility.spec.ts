import { expect, test } from '@playwright/test';
import {
  CHARGING,
  batteryReading,
  chargingLabel,
  emitBattery,
  refreshBattery,
  routeBattery,
  undeterminedLabel,
  unavailableLabel,
  unsupportedLabel,
} from '../helpers/battery-device';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
  STUB_STA_IP,
} from '../helpers/provisioning-stub';

const unavailableCases = [
  {
    name: 'supported unknown',
    snapshot: { supported: true, voltage_mv: null, level_pct: null, charge_state: 'unknown' },
    status: 200,
    label: unavailableLabel,
  },
  {
    name: 'unsupported hardware',
    snapshot: { supported: false, voltage_mv: null, level_pct: null, charge_state: 'unsupported' },
    status: 200,
    label: unsupportedLabel,
  },
  {
    name: 'legacy HTTP 404',
    snapshot: { error: 'not found' },
    status: 404,
    label: unavailableLabel,
  },
  {
    name: 'invalid out-of-range measurement',
    snapshot: { ...CHARGING, voltage_mv: 9000 },
    status: 200,
    label: unavailableLabel,
  },
] as const;

test.describe('Battery compatibility', () => {
  for (const scenario of unavailableCases) {
    test(`${scenario.name} leaves Wi-Fi and capture usable without invented numbers`, async ({
      page,
    }) => {
      await installProvisioningBluetoothStub(page, { batteryToken: null, exclusiveHttp: true });
      await routeBattery(page, scenario.snapshot, scenario.status);
      await addBleDeviceAndOpenSettings(page);
      await joinHomeNetwork(page);
      await expect(page.getByLabel(scenario.label, { exact: true })).toBeVisible();
      await expect(refreshBattery(page)).toBeEnabled();
      await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible();
      await expect(batteryReading(page)).not.toHaveAttribute('aria-label', /%|\d\.\d\d V/);
      await page.getByLabel('Photos', { exact: true }).click();
      await page.getByLabel('Take a photo', { exact: true }).click();
      await expect.poll(() => page.evaluate(() => window.__batteryDevice.captures)).toBe(1);
    });
  }

  test('legacy Bluetooth silence leaves the link usable after its bounded optional read', async ({
    page,
  }) => {
    await installProvisioningBluetoothStub(page, { batteryToken: null, exclusiveHttp: true });
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel(unavailableLabel, { exact: true })).toBeVisible();
    await expect(refreshBattery(page)).toBeEnabled({ timeout: 6000 });
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible();
    await page.getByLabel('Photos', { exact: true }).click();
    await page.getByLabel('Take a photo', { exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__batteryDevice.captures)).toBe(1);
  });

  test('invalid and mixed-null HTTP refreshes preserve the accepted measurement as old', async ({
    page,
  }) => {
    await installProvisioningBluetoothStub(page, {
      batteryToken: 'BATTERY:3920,72,C',
      exclusiveHttp: true,
    });
    const http = await routeBattery(page);
    await addBleDeviceAndOpenSettings(page);
    await joinHomeNetwork(page);
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
    for (const invalid of [
      { ...CHARGING, level_pct: 101 },
      { ...CHARGING, charge_state: 'unknown', level_pct: null },
      { ...CHARGING, charge_state: 'unknown', voltage_mv: null },
    ]) {
      const reads = http.reads();
      http.reply(invalid);
      await refreshBattery(page).click();
      await expect.poll(http.reads).toBe(reads + 1);
      await expect(refreshBattery(page)).toBeEnabled();
      await expect(page.getByLabel(/Last reading.*72%.*3\.92 V.*Likely charging/)).toBeVisible();
    }
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible();
  });

  test('disconnect marks the reading old and disables refresh', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { batteryToken: 'BATTERY:3920,72,C' });
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
    await page.evaluate(() => window.__batteryDevice.disconnect());
    await expect(page.getByLabel(/Last reading.*72%.*3\.92 V.*Likely charging/)).toBeVisible();
    await expect(refreshBattery(page)).toBeDisabled();
  });

  test('undetermined Bluetooth readings retain numbers and reject mixed pairs', async ({
    page,
  }) => {
    await installProvisioningBluetoothStub(page, { batteryToken: 'BATTERY:3920,72,C' });
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
    await emitBattery(page, 'BATTERY:3920,72,U');
    await expect(page.getByLabel(undeterminedLabel, { exact: true })).toBeVisible();
    for (const invalid of ['BATTERY:3920,-1,U', 'BATTERY:-1,72,U']) {
      await page.evaluate((token) => window.__batteryDevice.setReply(token), invalid);
      await refreshBattery(page).click();
      await expect(
        page.getByLabel(/Last reading.*72%.*3\.92 V.*Charge state undetermined/),
      ).toBeVisible({ timeout: 6000 });
      await expect(refreshBattery(page)).toBeEnabled();
      await expect(
        page.getByLabel(/Last reading.*72%.*3\.92 V.*Charge state undetermined/),
      ).toBeVisible();
    }
    await emitBattery(page, 'BATTERY:-1,-1,U');
    await expect(page.getByLabel(unavailableLabel, { exact: true })).toBeVisible();
    await emitBattery(page, 'BATTERY:-1,-1,X');
    await expect(page.getByLabel(unsupportedLabel, { exact: true })).toBeVisible();
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible();
  });

  test('stale telemetry becomes current again on an unchanged periodic snapshot', async ({
    page,
  }) => {
    await page.clock.install();
    await installProvisioningBluetoothStub(page, { batteryToken: 'BATTERY:3920,72,C' });
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
    // The UI spec allows a 20-second freshness window over the device's
    // 10-second publication cadence. Advance time, without a real-time sleep.
    await page.clock.fastForward(21000);
    await expect(page.getByLabel(/Last reading.*72%.*3\.92 V.*Likely charging/)).toBeVisible();
    await emitBattery(page, 'BATTERY:3920,72,C');
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
  });

  test('a newer Wi-Fi battery event wins over a delayed HTTP snapshot', async ({ page }) => {
    await installProvisioningBluetoothStub(page, {
      batteryToken: 'BATTERY:3920,72,C',
      exclusiveHttp: true,
    });
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    await page.route(
      (url) => url.host === STUB_STA_IP && url.pathname === '/battery',
      async (route) => {
        reads += 1;
        await pending;
        await route.fulfill({ json: CHARGING });
      },
    );
    await addBleDeviceAndOpenSettings(page);
    await joinHomeNetwork(page);
    await expect.poll(() => reads).toBe(1);
    await emitBattery(page, 'BATTERY:4000,80,N');
    const newest = page.getByLabel('Battery ≈ 80% · 4.00 V · Likely not charging', { exact: true });
    await expect(newest).toBeVisible();
    release();
    await expect(refreshBattery(page)).toBeEnabled();
    await expect(newest).toBeVisible();
  });
});
