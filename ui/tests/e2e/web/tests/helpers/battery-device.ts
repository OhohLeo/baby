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

// Accessible labels of the Settings battery badge (the only battery display).
export const chargingLabel = 'Battery 72%, likely charging';
export const dischargingLabel = 'Battery 80%, likely discharging';
export const undeterminedLabel = 'Battery 72%, charge state undetermined';
export const fullLabel = 'Battery 100%, estimated full';
export const lastReading = (label: string) => `Last reading · ${label}`;
export const batteryBadge = (page: Page) => page.getByLabel(/^(Last reading · )?Batter(y|ie) /);

/** No numeric level means no badge at all: nothing invented, no placeholder. */
export async function expectNoBatteryBadge(page: Page) {
  await expect(batteryBadge(page)).toHaveCount(0);
}

/**
 * With no manual refresh control, returning to the foreground is the app's
 * on-demand read (AppState → `refreshBattery`). react-native-web derives
 * AppState from `document.visibilityState`, so cycle it hidden → visible.
 */
export async function foregroundApp(page: Page) {
  await page.evaluate(() => {
    for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
}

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
