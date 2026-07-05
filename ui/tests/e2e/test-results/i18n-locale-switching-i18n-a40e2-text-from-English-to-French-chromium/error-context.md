# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: i18n-locale-switching.spec.ts >> i18n Locale Switching E2E >> switching locale changes UI text from English to French
- Location: tests/i18n-locale-switching.spec.ts:70:7

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByText('Settings')
Expected: visible
Error: strict mode violation: getByText('Settings') resolved to 3 elements:
    1) <div dir="auto" class="css-text-146c3p1 r-textAlign-fdjqy7 r-fontSize-1gkfh8e r-fontWeight-1kfrs79 r-letterSpacing-1dpkw9">Settings</div> aka getByLabel('Settings').getByText('Settings')
    2) <div dir="auto" data-testid="button-text" class="css-text-146c3p1 r-maxWidth-dnmrzs r-overflow-1udh08x r-textOverflow-1udbk01 r-whiteSpace-3s2u2q r-wordWrap-1iln25a r-marginBlock-15a3drq r-textAlign-q4m81j r-marginInline-8dgmk1 r-userSelect-lrvibr">Open Settings</div> aka getByRole('button', { name: 'Open Settings' })
    3) <div dir="auto" class="css-text-146c3p1 r-textAlign-fdjqy7 r-fontSize-yy2aun r-lineHeight-1h1c4di">Settings</div> aka getByText('Settings').nth(2)

Call log:
  - Expect "toBeVisible" with timeout 5000ms
  - waiting for getByText('Settings')

```

# Page snapshot

```yaml
- generic [ref=e6]:
  - generic [ref=e7]:
    - generic "Settings" [ref=e9] [cursor=pointer]:
      - generic [ref=e11]: Settings
    - generic "Switch language" [ref=e12] [cursor=pointer]
    - generic "Toggle theme" [ref=e13] [cursor=pointer]
    - generic "Devices" [ref=e14] [cursor=pointer]
  - generic [ref=e18]:
    - generic [ref=e21]:
      - alert [ref=e23]: Bluetooth and location permissions are required to discover and connect to devices.
      - generic [ref=e24]:
        - button "Grant" [ref=e26] [cursor=pointer]:
          - generic [ref=e28]: Grant
        - button "Open Settings" [ref=e30] [cursor=pointer]:
          - generic [ref=e32]: Open Settings
    - generic [ref=e34]: Settings
    - generic [ref=e35]: Selected device
    - generic [ref=e38]:
      - generic "Open devices" [ref=e39] [cursor=pointer]
      - generic [ref=e41]:
        - generic [ref=e42]: No device selected
        - generic [ref=e43]: Open Devices from the sidebar to add or select equipment.
    - generic [ref=e44]: About
    - generic [ref=e46]:
      - generic [ref=e47]:
        - generic [ref=e48]: App version
        - generic [ref=e49]: 1.0.0
      - generic [ref=e51]:
        - generic [ref=e52]: Transport
        - generic [ref=e53]: BLE discovery · Wi-Fi link
```

# Test source

```ts
  1   | import { test, expect, Page } from '@playwright/test';
  2   | 
  3   | /**
  4   |  * E2E tests for i18n language switching (LocaleToggle).
  5   |  *
  6   |  * The LocaleToggle cycles between `en` → `fr` → `en`. Its own accessibilityLabel
  7   |  * is translated (`nav.switchLanguage`), so after switching to French the button
  8   |  * must be found by its French label "Changer de langue".
  9   |  *
  10  |  * All UI components now use `useLocale().t()` for user-facing text, so switching
  11  |  * the locale re-renders the entire Settings screen with translated strings.
  12  |  *
  13  |  * Selectors follow the project rules:
  14  |  *   - Interactive elements: `getByLabel(...)` backed by `accessibilityLabel`.
  15  |  *   - Content assertions: `getByText(...)` for non-interactive <Text> nodes,
  16  |  *     only on the visible screen (no modal is open during these tests).
  17  |  *   - Click hydration: wrapped in `toPass` to survive pre-hydration lost clicks.
  18  |  */
  19  | 
  20  | /**
  21  |  * Returns the LocaleToggle locator for the given locale.
  22  |  * The button's accessibilityLabel is translated, so the selector changes.
  23  |  */
  24  | function localeToggle(page: Page, locale: 'en' | 'fr') {
  25  |   return page.getByLabel(locale === 'en' ? 'Switch language' : 'Changer de langue');
  26  | }
  27  | 
  28  | /**
  29  |  * Clicks the LocaleToggle with pre-hydration retry. Under parallel workers the
  30  |  * Expo dev bundle can paint the button before onPress is wired, dropping the
  31  |  * first click. `toPass` retries until the expected post-click state appears.
  32  |  */
  33  | async function switchLocale(page: Page, from: 'en' | 'fr') {
  34  |   const to = from === 'en' ? 'fr' : 'en';
  35  |   await expect(async () => {
  36  |     await localeToggle(page, from).click();
  37  |     // After switching, the toggle's own accessibilityLabel changes.
  38  |     // Wait for the new label to appear as proof the re-render happened.
  39  |     await expect(localeToggle(page, to)).toBeVisible({ timeout: 2000 });
  40  |   }).toPass({ timeout: 15000 });
  41  | }
  42  | 
  43  | test.describe('i18n Locale Switching E2E', () => {
  44  |   test.beforeEach(async ({ page }) => {
  45  |     await page.goto('/');
  46  |     // Wait for the Settings screen to fully render (English).
  47  |     // The NavRail Settings item has accessibilityLabel="Settings" and contains
  48  |     // a <Text> with the same string — scope with `.getByText` for a strong gate.
  49  |     await expect(page.getByLabel('Settings').getByText('Settings')).toBeVisible({
  50  |       timeout: 15000,
  51  |     });
  52  |   });
  53  | 
  54  |   // ─── 1. LocaleToggle visibility & accessibility ───────────────────────────
  55  | 
  56  |   test('LocaleToggle button is visible in NavRail', async ({ page }) => {
  57  |     await expect(page.getByLabel('Switch language')).toBeVisible();
  58  |   });
  59  | 
  60  |   test('LocaleToggle sits between Settings nav and ThemeToggle', async ({ page }) => {
  61  |     // All four NavRail elements should be visible simultaneously.
  62  |     await expect(page.getByLabel('Settings')).toBeVisible();
  63  |     await expect(page.getByLabel('Switch language')).toBeVisible();
  64  |     await expect(page.getByLabel('Toggle theme')).toBeVisible();
  65  |     await expect(page.getByLabel('Devices')).toBeVisible();
  66  |   });
  67  | 
  68  |   // ─── 2. Language switching end-to-end ──────────────────────────────────────
  69  | 
  70  |   test('switching locale changes UI text from English to French', async ({ page }) => {
  71  |     // --- English baseline ---
> 72  |     await expect(page.getByText('Settings')).toBeVisible();
      |                                              ^ Error: expect(locator).toBeVisible() failed
  73  |     await expect(page.getByText('Selected device')).toBeVisible();
  74  |     await expect(page.getByText('About')).toBeVisible();
  75  |     await expect(page.getByText('App version')).toBeVisible();
  76  | 
  77  |     // --- Switch to French ---
  78  |     await switchLocale(page, 'en');
  79  | 
  80  |     // --- French assertions ---
  81  |     await expect(page.getByText('Paramètres')).toBeVisible({ timeout: 5000 });
  82  |     await expect(page.getByText('Appareil sélectionné')).toBeVisible();
  83  |     await expect(page.getByText('À propos')).toBeVisible();
  84  |     await expect(page.getByText("Version de l'application")).toBeVisible();
  85  |   });
  86  | 
  87  |   test('switching locale twice cycles back to English', async ({ page }) => {
  88  |     // en → fr
  89  |     await switchLocale(page, 'en');
  90  |     await expect(page.getByText('Paramètres')).toBeVisible({ timeout: 5000 });
  91  | 
  92  |     // fr → en
  93  |     await switchLocale(page, 'fr');
  94  |     await expect(page.getByText('Settings')).toBeVisible({ timeout: 5000 });
  95  |     await expect(page.getByText('Selected device')).toBeVisible();
  96  |     await expect(page.getByText('About')).toBeVisible();
  97  |     await expect(page.getByText('App version')).toBeVisible();
  98  |   });
  99  | 
  100 |   test('LocaleToggle survives rapid cycling without crash', async ({ page }) => {
  101 |     // en → fr → en → fr → en
  102 |     await switchLocale(page, 'en');
  103 |     await switchLocale(page, 'fr');
  104 |     await switchLocale(page, 'en');
  105 |     await switchLocale(page, 'fr');
  106 |     await switchLocale(page, 'en');
  107 | 
  108 |     // App should be stable and showing English text.
  109 |     await expect(page.getByText('Settings')).toBeVisible({ timeout: 5000 });
  110 |     await expect(page.getByLabel('Switch language')).toBeVisible();
  111 |   });
  112 | 
  113 |   // ─── 3. Single translation display (no duplication / no mixing) ────────────
  114 | 
  115 |   test('only French text is shown after switching (no English remnants)', async ({
  116 |     page,
  117 |   }) => {
  118 |     await switchLocale(page, 'en');
  119 | 
  120 |     // French strings must be present.
  121 |     await expect(page.getByText('Paramètres')).toBeVisible({ timeout: 5000 });
  122 |     await expect(page.getByText('Appareil sélectionné')).toBeVisible();
  123 | 
  124 |     // English-only strings must NOT be present.
  125 |     // "Selected device" is unique to the Settings screen (not behind a modal).
  126 |     await expect(page.getByText('Selected device')).not.toBeVisible();
  127 |     await expect(page.getByText('App version')).not.toBeVisible();
  128 |   });
  129 | 
  130 |   test('no mixed languages displayed simultaneously', async ({ page }) => {
  131 |     await switchLocale(page, 'en');
  132 | 
  133 |     // Wait for re-render to settle.
  134 |     await expect(page.getByText('Paramètres')).toBeVisible({ timeout: 5000 });
  135 | 
  136 |     // Every English-only string should be gone.
  137 |     await expect(page.getByText('Selected device')).not.toBeVisible();
  138 |     await expect(page.getByText('About')).not.toBeVisible();
  139 |     await expect(page.getByText('App version')).not.toBeVisible();
  140 |     await expect(page.getByText('BLE discovery · Wi-Fi link')).not.toBeVisible();
  141 | 
  142 |     // Every French replacement should be present.
  143 |     await expect(page.getByText('Appareil sélectionné')).toBeVisible();
  144 |     await expect(page.getByText('À propos')).toBeVisible();
  145 |     await expect(page.getByText("Version de l'application")).toBeVisible();
  146 |     await expect(page.getByText('Découverte BLE · Liaison Wi-Fi')).toBeVisible();
  147 |   });
  148 | 
  149 |   // ─── 4. Translation content validation ─────────────────────────────────────
  150 | 
  151 |   test('translation: Settings → Paramètres', async ({ page }) => {
  152 |     // English baseline — AppBar title + NavRail label both show "Settings".
  153 |     await expect(page.getByText('Settings')).toBeVisible();
  154 | 
  155 |     await switchLocale(page, 'en');
  156 | 
  157 |     // French: both the AppBar title and the NavRail label become "Paramètres".
  158 |     await expect(page.getByText('Paramètres')).toBeVisible({ timeout: 5000 });
  159 |     await expect(page.getByText('Settings')).not.toBeVisible();
  160 |   });
  161 | 
  162 |   test('translation: About → À propos', async ({ page }) => {
  163 |     await expect(page.getByText('About')).toBeVisible();
  164 | 
  165 |     await switchLocale(page, 'en');
  166 | 
  167 |     await expect(page.getByText('À propos')).toBeVisible({ timeout: 5000 });
  168 |     await expect(page.getByText('About')).not.toBeVisible();
  169 |   });
  170 | 
  171 |   test('translation: App version → Version de l\'application', async ({ page }) => {
  172 |     await expect(page.getByText('App version')).toBeVisible();
```