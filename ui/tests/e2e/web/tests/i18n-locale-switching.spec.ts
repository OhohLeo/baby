import { test, expect, Page } from '@playwright/test';
import { bluetoothTab, closeSheet, openAddView, wifiTab } from './helpers/devices-sheet';

/**
 * E2E tests for i18n language switching (LocaleToggle).
 *
 * The LocaleToggle cycles between `en` → `fr` → `en`. Its own accessibilityLabel
 * is translated (`nav.switchLanguage`), so after switching to French the button
 * must be found by its French label "Changer de langue".
 *
 * All UI components now use `useLocale().t()` for user-facing text, so switching
 * the locale re-renders the entire Settings screen with translated strings.
 *
 * Selectors follow the project rules:
 *   - Interactive elements: `getByLabel(...)` backed by `accessibilityLabel`.
 *   - Content assertions: `getByText(...)` for non-interactive <Text> nodes,
 *     only on the visible screen (no modal is open during these tests).
 *   - Click hydration: wrapped in `toPass` to survive pre-hydration lost clicks.
 */

/**
 * Returns the LocaleToggle locator for the given locale.
 * The button's accessibilityLabel is translated, so the selector changes.
 */
function localeToggle(page: Page, locale: 'en' | 'fr') {
  return page.getByLabel(locale === 'en' ? 'Switch language' : 'Changer de langue');
}

/**
 * Clicks the LocaleToggle with pre-hydration retry. Under parallel workers the
 * Expo dev bundle can paint the button before onPress is wired, dropping the
 * first click. `toPass` retries until the expected post-click state appears.
 */
async function switchLocale(page: Page, from: 'en' | 'fr') {
  const to = from === 'en' ? 'fr' : 'en';
  await expect(async () => {
    await localeToggle(page, from).click();
    // After switching, the toggle's own accessibilityLabel changes.
    // Wait for the new label to appear as proof the re-render happened.
    await expect(localeToggle(page, to)).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
}

test.describe('i18n Locale Switching E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    // Wait for the Settings screen to fully render (English).
    // The NavRail Settings item has accessibilityLabel="Settings" and contains
    // a <Text> with the same string — scope with `.getByText` for a strong gate.
    await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({
      timeout: 15000,
    });
  });

  // ─── 1. LocaleToggle visibility & accessibility ───────────────────────────

  test('LocaleToggle button is visible in NavRail', async ({ page }) => {
    await expect(page.getByLabel('Switch language')).toBeVisible();
  });

  test('LocaleToggle sits between Settings nav and ThemeToggle', async ({ page }) => {
    // All four NavRail elements should be visible simultaneously.
    await expect(page.getByLabel('Settings', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Switch language')).toBeVisible();
    await expect(page.getByLabel('Toggle theme')).toBeVisible();
    await expect(page.getByLabel('Devices', { exact: true })).toBeVisible();
  });

  // ─── 2. Language switching end-to-end ──────────────────────────────────────

  test('switching locale changes UI text from English to French', async ({ page }) => {
    // --- English baseline ---
    await expect(page.getByText('Settings', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Selected device', { exact: true })).toBeVisible();
    await expect(page.getByText('About', { exact: true })).toBeVisible();
    await expect(page.getByText('App version', { exact: true })).toBeVisible();

    // --- Switch to French ---
    await switchLocale(page, 'en');

    // --- French assertions ---
    await expect(page.getByText('Paramètres', { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByText('Appareil sélectionné', { exact: true })).toBeVisible();
    await expect(page.getByText('À propos', { exact: true })).toBeVisible();
    await expect(page.getByText("Version de l'application", { exact: true })).toBeVisible();
  });

  test('switching locale twice cycles back to English', async ({ page }) => {
    // en → fr
    await switchLocale(page, 'en');
    await expect(page.getByText('Paramètres', { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });

    // fr → en
    await switchLocale(page, 'fr');
    await expect(page.getByText('Settings', { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByText('Selected device', { exact: true })).toBeVisible();
    await expect(page.getByText('About', { exact: true })).toBeVisible();
    await expect(page.getByText('App version', { exact: true })).toBeVisible();
  });

  test('LocaleToggle survives rapid cycling without crash', async ({ page }) => {
    // en → fr → en → fr → en (4 switches = back to English)
    await switchLocale(page, 'en');
    await switchLocale(page, 'fr');
    await switchLocale(page, 'en');
    await switchLocale(page, 'fr');

    // Wait a bit for all re-renders to settle
    await page.waitForTimeout(1000);

    // App should be stable and showing English text.
    // Check that French text is gone and English text is present.
    await expect(page.getByText('Paramètres', { exact: true })).not.toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Settings', { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByLabel('Switch language')).toBeVisible();
  });

  // ─── 3. Single translation display (no duplication / no mixing) ────────────

  test('only French text is shown after switching (no English remnants)', async ({ page }) => {
    await switchLocale(page, 'en');

    // French strings must be present.
    await expect(page.getByText('Paramètres', { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByText('Appareil sélectionné', { exact: true })).toBeVisible();

    // English-only strings must NOT be present.
    // "Selected device" is unique to the Settings screen (not behind a modal).
    await expect(page.getByText('Selected device', { exact: true })).not.toBeVisible();
    await expect(page.getByText('App version', { exact: true })).not.toBeVisible();
  });

  test('no mixed languages displayed simultaneously', async ({ page }) => {
    await switchLocale(page, 'en');

    // Wait for re-render to settle.
    await expect(page.getByText('Paramètres', { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });

    // Every English-only string should be gone.
    await expect(page.getByText('Selected device', { exact: true })).not.toBeVisible();
    await expect(page.getByText('About', { exact: true })).not.toBeVisible();
    await expect(page.getByText('App version', { exact: true })).not.toBeVisible();
    await expect(page.getByText('No device selected', { exact: true })).not.toBeVisible();

    // Every French replacement should be present.
    await expect(page.getByText('Appareil sélectionné', { exact: true })).toBeVisible();
    await expect(page.getByText('À propos', { exact: true })).toBeVisible();
    await expect(page.getByText("Version de l'application", { exact: true })).toBeVisible();
    await expect(page.getByText('Aucun appareil sélectionné', { exact: true })).toBeVisible();
  });

  // ─── 4. Translation content validation ─────────────────────────────────────

  test('translation: Settings → Paramètres', async ({ page }) => {
    // English baseline — AppBar title + NavRail label both show "Settings".
    await expect(page.getByText('Settings', { exact: true }).first()).toBeVisible();

    await switchLocale(page, 'en');

    // French: both the AppBar title and the NavRail label become "Paramètres".
    await expect(page.getByText('Paramètres', { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByText('Settings', { exact: true })).not.toBeVisible();
  });

  test('translation: About → À propos', async ({ page }) => {
    await expect(page.getByText('About', { exact: true })).toBeVisible();

    await switchLocale(page, 'en');

    await expect(page.getByText('À propos', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('About', { exact: true })).not.toBeVisible();
  });

  test("translation: App version → Version de l'application", async ({ page }) => {
    await expect(page.getByText('App version', { exact: true })).toBeVisible();

    await switchLocale(page, 'en');

    await expect(page.getByText("Version de l'application", { exact: true })).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByText('App version', { exact: true })).not.toBeVisible();
  });

  test('translation: Selected device → Appareil sélectionné', async ({ page }) => {
    await expect(page.getByText('Selected device', { exact: true })).toBeVisible();

    await switchLocale(page, 'en');

    await expect(page.getByText('Appareil sélectionné', { exact: true })).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByText('Selected device', { exact: true })).not.toBeVisible();
  });

  // A full sentence, so it catches interpolation/wrapping regressions that the
  // one-word labels above would not. (It replaced the "Transport" InfoRow, which
  // the Settings screen no longer renders.)
  test('translation: empty-state hint changes locale', async ({ page }) => {
    await expect(
      page.getByText('Open Devices from the sidebar to add or select equipment.'),
    ).toBeVisible();

    await switchLocale(page, 'en');

    await expect(
      page.getByText(
        'Ouvrez Appareils depuis la barre latérale pour ajouter ou sélectionner un équipement.',
      ),
    ).toBeVisible({ timeout: 5000 });
    await expect(
      page.getByText('Open Devices from the sidebar to add or select equipment.'),
    ).not.toBeVisible();
  });

  test('translation: strings identical in both locales remain stable', async ({ page }) => {
    // "Wi-Fi" and "Bluetooth" are spelled the same in en and fr, so the segment
    // tabs must survive the switch untouched. They live in the Devices sheet,
    // and the LocaleToggle sits behind that modal — so close it before toggling.
    await openAddView(page, 'en');
    await expect(wifiTab(page)).toBeVisible();
    await expect(bluetoothTab(page)).toBeVisible();
    await closeSheet(page, 'en');

    await switchLocale(page, 'en');
    await expect(page.getByText('Paramètres', { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });

    await openAddView(page, 'fr');
    await expect(wifiTab(page)).toBeVisible();
    await expect(bluetoothTab(page)).toBeVisible();
  });

  // ─── 5. NavRail accessibility labels update with locale ────────────────────

  test('NavRail accessibility labels switch to French', async ({ page }) => {
    // English labels
    await expect(page.getByLabel('Settings', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Switch language')).toBeVisible();
    await expect(page.getByLabel('Toggle theme')).toBeVisible();
    await expect(page.getByLabel('Devices', { exact: true })).toBeVisible();

    await switchLocale(page, 'en');

    // French labels
    await expect(page.getByLabel('Paramètres', { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByLabel('Changer de langue')).toBeVisible();
    await expect(page.getByLabel('Changer le thème')).toBeVisible();
    await expect(page.getByLabel('Appareils', { exact: true })).toBeVisible();

    // English labels should be gone.
    await expect(page.getByLabel('Switch language')).not.toBeVisible();
    await expect(page.getByLabel('Toggle theme')).not.toBeVisible();
  });
});
