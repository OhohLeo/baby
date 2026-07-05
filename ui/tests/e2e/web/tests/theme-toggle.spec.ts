import { test, expect } from '@playwright/test';

test.describe('Theme Toggle E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({ timeout: 15000 });
  });

  test('theme toggle button is visible in nav rail', async ({ page }) => {
    await expect(page.getByLabel('Toggle theme')).toBeVisible();
  });

  test('theme toggle button is clickable', async ({ page }) => {
    const toggle = page.getByLabel('Toggle theme');
    await toggle.click();
    await page.waitForTimeout(300);
    await expect(toggle).toBeVisible();
  });
});
