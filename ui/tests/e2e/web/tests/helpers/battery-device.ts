import { expect, type Page } from '@playwright/test';
import { closeSheet, openAddView, wifiTab } from './devices-sheet';
import { STUB_STA_IP } from './provisioning-stub';

/** Values from contracts/http/openapi.yaml's deterministic charging example. */
export const CHARGING = {
  supported: true,
  voltage_mv: 3920,
  level_pct: 72,
  charge_state: 'charging',
} as const;

export const chargingLabel = 'Battery ≈ 72% · 3.92 V · Likely charging';
export const undeterminedLabel = 'Battery ≈ 72% · 3.92 V · Charge state undetermined';
export const fullLabel = 'Battery ≈ 100% · 4.20 V · Estimated full';
export const unavailableLabel = 'Battery · Reading unavailable';
export const unsupportedLabel = 'Battery · Unsupported';
export const refreshBattery = (page: Page) =>
  page.getByLabel('Refresh battery reading', { exact: true });
export const batteryReading = (page: Page) => page.getByLabel(/^Battery/);

/** Add through the same HTTP input a user uses; no persisted app state injection. */
export async function addWifiDevice(page: Page, address = 'http://prism:4010') {
  await page.goto('/');
  await expect(page.getByLabel('Settings', { exact: true })).toBeVisible({ timeout: 15000 });
  await openAddView(page);
  await wifiTab(page).click();
  await page.getByLabel('HTTP target address', { exact: true }).fill(address);
  await page.getByLabel('Add device', { exact: true }).click();
  await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 15000 });
  await closeSheet(page);
}

/** Stateful device HTTP snapshot, intercepted at the real contract endpoint. */
export async function routeBattery(page: Page, initial: unknown = CHARGING, initialStatus = 200) {
  let body = initial;
  let status = initialStatus;
  let reads = 0;
  await page.route(
    (url) => url.host === STUB_STA_IP && url.pathname === '/battery',
    async (route) => {
      reads += 1;
      await route.fulfill({ status, json: body });
    },
  );
  return {
    reads: () => reads,
    reply: (next: unknown, nextStatus = 200) => {
      body = next;
      status = nextStatus;
    },
  };
}

type BatteryDeviceControl = {
  commands: string[];
  captures: number;
  setReply: (token: string | null) => void;
  emit: (token: string) => void;
  disconnect: () => void;
};

declare global {
  interface Window {
    __batteryDevice: BatteryDeviceControl;
  }
}

export async function emitBattery(page: Page, token: string) {
  await page.evaluate((value) => window.__batteryDevice.emit(value), token);
}

export async function batteryCommands(page: Page) {
  return page.evaluate(() =>
    window.__batteryDevice.commands.filter((command) => command === 'GET_BATTERY'),
  );
}
