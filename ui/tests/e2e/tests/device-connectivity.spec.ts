import { test, expect, Page } from '@playwright/test';

// Opens the Devices sheet and waits until it is actually mounted. The sheet is a
// react-native Modal rendered over the Settings screen; asserting on a
// sheet-only control ("Close devices") avoids false positives from text that
// also exists on the screen behind the modal (e.g. "Open Devices from the
// sidebar").
//
// The click is retried: the Expo web dev bundle can finish painting (so the
// button is visible) a moment before it finishes hydrating (so onPress is
// wired), which drops the first tap under load. Re-tapping until the sheet
// appears makes the open deterministic.
async function openDevicesSheet(page: Page) {
  await expect(async () => {
    await page.getByLabel('Open devices').click();
    await expect(page.getByLabel('Close devices')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
}

test.describe('Device Connectivity E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({ timeout: 15000 });
  });

  test('Devices sheet opens when clicking Open devices', async ({ page }) => {
    await openDevicesSheet(page);
    await expect(page.getByLabel('Wi-Fi')).toBeVisible();
    await expect(page.getByLabel('Bluetooth')).toBeVisible();
  });

  test('Wi-Fi tab shows HTTP target address input', async ({ page }) => {
    await openDevicesSheet(page);
    await page.getByLabel('Wi-Fi').click();
    await expect(page.getByLabel('HTTP target address')).toBeVisible();
    await expect(page.getByLabel('Add device')).toBeVisible();
  });

  test('Add button is disabled when input is empty', async ({ page }) => {
    await openDevicesSheet(page);
    await page.getByLabel('Wi-Fi').click();
    await expect(page.getByLabel('Add device')).toHaveCSS('opacity', '0.5');
  });

  test('entering unreachable address shows connection failed', async ({ page }) => {
    await openDevicesSheet(page);
    await page.getByLabel('Wi-Fi').click();
    await page.getByLabel('HTTP target address').fill('192.168.1.100');
    await expect(page.getByLabel('Add device')).toHaveCSS('opacity', '1');
    await page.getByLabel('Add device').click();
    await expect(page.getByText(/Connection failed/)).toBeVisible({ timeout: 10000 });
  });

  test('connects to ESP32 device via Wi-Fi HTTP', async ({ page }) => {
    await openDevicesSheet(page);
    await page.getByLabel('Wi-Fi').click();
    await page.getByLabel('HTTP target address').fill('http://prism:4010');
    await expect(page.getByLabel('Add device')).toHaveCSS('opacity', '1');
    await page.getByLabel('Add device').click();
    await expect(page.getByText('Connected').first()).toBeVisible({ timeout: 10000 });
  });
});
