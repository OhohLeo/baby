import { expect, Page } from '@playwright/test';

// Shared drivers for the Devices sheet. Both device specs used to carry their
// own copies; they drifted apart from the UI and from each other.
//
// Selector notes (the app defines no testIDs — everything is an
// accessibilityLabel, which react-native-web renders as aria-label):
//   "Devices"          - NavRail FAB that opens the sheet. Preferred over the
//                        Settings empty-state button ("Open devices"), which
//                        disappears the moment a device is remembered.
//   "Wi-Fi"/"Bluetooth"- the add-view segment tabs. Both need `exact: true`:
//                        ConnectionIcons labels its glyph "Bluetooth Connected"
//                        / "Bluetooth Connecting", which a substring match on a
//                        list row would also hit.
//   "Close devices"    - the sheet scrim; the only way to dismiss the sheet.
//
// The two interactive labels are translated, so callers running under a
// non-default locale pass one. The segment tabs are spelled the same in every
// locale we ship and need no such treatment.

type Locale = 'en' | 'fr';

const labels = {
  en: { devices: 'Devices', close: 'Close devices' },
  fr: { devices: 'Appareils', close: 'Fermer les appareils' },
} as const satisfies Record<Locale, { devices: string; close: string }>;

/** Sentinel that the sheet is mounted in its "Add new devices" view. */
export const wifiTab = (page: Page) => page.getByLabel('Wi-Fi', { exact: true });

/** Sentinel for the Bluetooth segment tab. */
export const bluetoothTab = (page: Page) => page.getByLabel('Bluetooth', { exact: true });

/**
 * Open the Devices sheet.
 *
 * With no remembered device the sheet skips its list view and mounts directly
 * in "Add new devices" (DevicesSheet: `effectiveView = devices.length === 0 ?
 * 'add' : view`), so the segment tabs — not the header "+" — are the reliable
 * open sentinel.
 *
 * The click is retried: the Expo web dev bundle can finish painting (so the FAB
 * is visible) a moment before it finishes hydrating (so onPress is wired), which
 * drops the first tap under load.
 */
export async function openAddView(page: Page, locale: Locale = 'en') {
  await expect(async () => {
    await page.getByLabel(labels[locale].devices, { exact: true }).click();
    await expect(wifiTab(page)).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
}

/**
 * Dismiss the sheet by tapping the scrim.
 *
 * The scrim fills the viewport but the sheet is painted on top of its lower
 * portion, so a default centre-of-element click can land on the sheet instead.
 * Aim near the top-left corner, which the sheet never covers.
 */
export async function closeSheet(page: Page, locale: Locale = 'en') {
  await page.getByLabel(labels[locale].close).click({ position: { x: 10, y: 10 } });
  await expect(wifiTab(page)).toBeHidden();
}

/**
 * Navigate to the notifications page, where connect/disconnect results land.
 *
 * The bell only mounts once there is at least one notification — that
 * conditional mount is itself an assertion several specs rely on. It is a rail
 * link to `/notifications` rather than a popover trigger, so this is a
 * navigation. The sheet is a Modal painted over the bell, so it has to go first.
 */
export async function openNotifications(page: Page) {
  await closeSheet(page);
  await page.getByLabel('Open notifications').click();
}
