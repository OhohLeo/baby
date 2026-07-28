import { test, expect } from '@playwright/test';

test.describe('Expo Web App E2E', () => {
  test('app loads and shows settings', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({ timeout: 15000 });
  });

  // The Bluetooth/Wi-Fi detail rows only exist inside the DeviceCard, which
  // renders once a device is remembered. On a fresh browser context nothing is
  // stored, so assert the sections a device-less Settings screen always shows.
  test('app shows device info sections', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Selected device')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('No device selected')).toBeVisible();
    await expect(
      page.getByText('Open Devices from the sidebar to add or select equipment.'),
    ).toBeVisible();
    await expect(page.getByText('About')).toBeVisible();
    await expect(page.getByText('App version')).toBeVisible();
  });
});
