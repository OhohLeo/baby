import { expect, test } from '@playwright/test';
import {
  CHARGING,
  batteryCommands,
  chargingLabel,
  dischargingLabel,
  emitBattery,
  expectNoBatteryBadge,
  foregroundApp,
  lastReading,
  routeBattery,
  undeterminedLabel,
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
  },
  {
    name: 'unsupported hardware',
    snapshot: { supported: false, voltage_mv: null, level_pct: null, charge_state: 'unsupported' },
    status: 200,
  },
  {
    name: 'legacy HTTP 404',
    snapshot: { error: 'not found' },
    status: 404,
  },
  {
    name: 'invalid out-of-range measurement',
    snapshot: { ...CHARGING, voltage_mv: 9000 },
    status: 200,
  },
] as const;

test.describe('Battery compatibility', () => {
  for (const scenario of unavailableCases) {
    test(`${scenario.name} shows no badge and leaves Wi-Fi and capture usable`, async ({
      page,
    }) => {
      await installProvisioningBluetoothStub(page, { batteryToken: null, exclusiveHttp: true });
      const http = await routeBattery(page, scenario.snapshot, scenario.status);
      await addBleDeviceAndOpenSettings(page);
      await joinHomeNetwork(page);
      await expect.poll(http.reads).toBeGreaterThan(0);
      await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible();
      await expectNoBatteryBadge(page);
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
    await expect.poll(() => batteryCommands(page)).toHaveLength(1);
    // The silent read is bounded: once it times out, a new read can start.
    await expect
      .poll(
        async () => {
          await foregroundApp(page);
          return (await batteryCommands(page)).length;
        },
        { timeout: 8000, intervals: [1000] },
      )
      .toBeGreaterThan(1);
    await expectNoBatteryBadge(page);
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible();
    await page.getByLabel('Photos', { exact: true }).click();
    await page.getByLabel('Take a photo', { exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__batteryDevice.captures)).toBe(1);
  });

  test('invalid and mixed-null HTTP reads preserve the accepted measurement as old', async ({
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
      await foregroundApp(page);
      await expect.poll(http.reads).toBe(reads + 1);
      await expect(page.getByLabel(lastReading(chargingLabel), { exact: true })).toBeVisible();
    }
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible();
  });

  test('disconnect keeps the reading visible, dimmed and labelled old', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { batteryToken: 'BATTERY:3920,72,C' });
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel(chargingLabel, { exact: true })).toHaveCSS('opacity', '1');
    await page.evaluate(() => window.__batteryDevice.disconnect());
    const old = page.getByLabel(lastReading(chargingLabel), { exact: true });
    await expect(old).toBeVisible();
    await expect(old).toHaveCSS('opacity', '0.5');
  });

  test('undetermined Bluetooth readings retain the level and reject mixed pairs', async ({
    page,
  }) => {
    await installProvisioningBluetoothStub(page, { batteryToken: 'BATTERY:3920,72,C' });
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel(chargingLabel, { exact: true })).toBeVisible();
    await emitBattery(page, 'BATTERY:3920,72,U');
    await expect(page.getByLabel(undeterminedLabel, { exact: true })).toBeVisible();
    for (const invalid of ['BATTERY:3920,-1,U', 'BATTERY:-1,72,U']) {
      const sent = (await batteryCommands(page)).length;
      await page.evaluate((token) => window.__batteryDevice.setReply(token), invalid);
      // A previous rejected read may still be within its bounded wait.
      await expect
        .poll(
          async () => {
            await foregroundApp(page);
            return (await batteryCommands(page)).length;
          },
          { timeout: 8000, intervals: [1000] },
        )
        .toBeGreaterThan(sent);
      await expect(page.getByLabel(lastReading(undeterminedLabel), { exact: true })).toBeVisible({
        timeout: 6000,
      });
    }
    await emitBattery(page, 'BATTERY:-1,-1,U');
    await expectNoBatteryBadge(page);
    await emitBattery(page, 'BATTERY:3920,72,U');
    await expect(page.getByLabel(undeterminedLabel, { exact: true })).toBeVisible();
    await emitBattery(page, 'BATTERY:-1,-1,X');
    await expectNoBatteryBadge(page);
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
    await expect(page.getByLabel(lastReading(chargingLabel), { exact: true })).toHaveCSS(
      'opacity',
      '0.5',
    );
    await emitBattery(page, 'BATTERY:3920,72,C');
    await expect(page.getByLabel(chargingLabel, { exact: true })).toHaveCSS('opacity', '1');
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
    const newest = page.getByLabel(dischargingLabel, { exact: true });
    await expect(newest).toBeVisible();
    const delivered = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/battery',
    );
    release();
    await delivered;
    // Give the app a beat to (wrongly) apply the late snapshot before asserting.
    await page.waitForTimeout(500);
    await expect(newest).toBeVisible();
    await expect(page.getByLabel(chargingLabel, { exact: true })).toHaveCount(0);
  });
});
