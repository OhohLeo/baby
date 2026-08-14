import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
} from './helpers/provisioning-stub';

/**
 * A failed mode change is never silent and never strands the user.
 *
 * The switch journeys have their own failure surface (the connection modal,
 * covered in `settings-transport-switch.spec.ts`). This file covers the one
 * that has no progress list to fail inside: sleeping is a single round trip, so
 * `switchToOff` deliberately creates NO `connectionSwitch` marker on the happy
 * path — a marker would flash a progress modal with nothing to report. Only the
 * refusal creates one, and that is exactly what must not be dropped.
 */
const offSegment = (page: Page) => page.getByLabel('No connection', { exact: true });

test.describe('Connection mode — failures', () => {
  test('a refused POST /sleep is surfaced and the device stays on Wi-Fi', async ({ page }) => {
    // The contract's only documented sleep failure: the device could not begin
    // the sequence (the firmware refuses while a USB host holds the SD volume).
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true, failSleep: true });
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Setup only: get the device onto Wi-Fi, which is a provisioning run now.
    await joinHomeNetwork(page);
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 30000 });

    await offSegment(page).click();

    // Surfaced, not swallowed — and the device is still where it was, so the
    // picker must not be showing a mode that is a lie.
    await expect(
      page.getByText('Could not switch connection mode. The device kept its current mode.'),
    ).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible();

    // Cancel abandons the attempt: clearing the marker is what closes the modal.
    await page.getByLabel('Cancel', { exact: true }).click();
    await expect(
      page.getByText('Could not switch connection mode. The device kept its current mode.'),
    ).toHaveCount(0);
    await expect(page.getByLabel('Rejoin network', { exact: true })).toBeVisible();
  });
});
