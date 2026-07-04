import { test, expect } from '@playwright/test';

test.describe('Expo Web App E2E', () => {
  test('app loads and shows settings', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({ timeout: 15000 });
  });

  test('app shows device info sections', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Selected device')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Bluetooth')).toBeVisible();
    await expect(page.getByText('Wi-Fi')).toBeVisible();
    await expect(page.getByText('About')).toBeVisible();
  });
});
