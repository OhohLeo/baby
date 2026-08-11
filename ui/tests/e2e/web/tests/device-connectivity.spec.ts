import { test, expect } from '@playwright/test';
import { openAddView, openNotifications, wifiTab } from './helpers/devices-sheet';

test.describe('Device Connectivity E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({ timeout: 15000 });
  });

  test('sheet opens straight into the add view when no device is remembered', async ({ page }) => {
    await openAddView(page);
    await expect(page.getByText('Add new devices')).toBeVisible();
    await expect(
      page.getByText('Select Wi-Fi or Bluetooth to discover nearby devices.'),
    ).toBeVisible();
    // An empty list has no list view to go back to, so the header carries
    // neither the "+" nor the "Back" button.
    await expect(page.getByLabel('Add device')).toHaveCount(0);
    await expect(page.getByLabel('Back')).toHaveCount(0);
  });

  test('Wi-Fi tab shows HTTP target address input', async ({ page }) => {
    await openAddView(page);
    await wifiTab(page).click();
    await expect(page.getByLabel('HTTP target address')).toBeVisible();
    // The manual-entry submit is now the only "Add device" control on screen.
    await expect(page.getByLabel('Add device')).toBeVisible();
  });

  test('Add button is disabled when input is empty', async ({ page }) => {
    await openAddView(page);
    await wifiTab(page).click();
    await expect(page.getByLabel('Add device')).toHaveCSS('opacity', '0.5');
  });

  test('entering unreachable address shows connection failed', async ({ page }) => {
    // An unroutable RFC1918 address blackholes (no RST) inside the Docker
    // bridge, so the connect flow burns its FULL escalating retry budget
    // before reporting failure: HTTP_TIMEOUTS_MS [5,10,15,20]s + delays
    // [0.5,1,2]s = 53.5 s worst case. The default 30 s test timeout expires
    // while the app is still (correctly) retrying — give the whole journey
    // room for the budget plus slack, and gate the bell wait on it too (the
    // bell only mounts once the first notification lands).
    test.setTimeout(120_000);
    await openAddView(page);
    await wifiTab(page).click();
    await page.getByLabel('HTTP target address').fill('192.168.1.100');
    await expect(page.getByLabel('Add device')).toHaveCSS('opacity', '1');
    await page.getByLabel('Add device').click();
    // A failed add keeps the sheet open on the add view; the failure is reported
    // through the notification center, which sits behind the sheet.
    await expect(page.getByLabel('Open notifications')).toBeVisible({ timeout: 70_000 });
    await openNotifications(page);
    await expect(page.getByText(/Connection failed/).first()).toBeVisible({ timeout: 10000 });
  });

  test('connects to ESP32 device via Wi-Fi HTTP', async ({ page }) => {
    await openAddView(page);
    await wifiTab(page).click();
    await page.getByLabel('HTTP target address').fill('http://prism:4010');
    await expect(page.getByLabel('Add device')).toHaveCSS('opacity', '1');
    await page.getByLabel('Add device').click();
    // The sheet stays open and flips back to the list view now that a device is
    // remembered, so the header regains its "+" and "Back" affordances.
    await expect(page.getByText('Your devices')).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Add device')).toBeVisible();
    // The host also renders on the Settings device card behind the sheet.
    await expect(page.getByText('prism:4010').first()).toBeVisible();
  });
});
