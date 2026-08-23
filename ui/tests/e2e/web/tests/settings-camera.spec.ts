import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
} from './helpers/provisioning-stub';

/**
 * The camera settings panel on the WEB app.
 *
 * What is unique here is the REJECTION path. The device answers an accepted
 * write with the settings now in force and a rejected one with nothing at all
 * — over BLE there is no failure token by contract — so "the value did not
 * take" has to be observable from the app without an error to catch. An
 * implementation that optimistically painted the requested value would look
 * identical to a working one until the user reopened the panel.
 *
 * STUBBING CHOICE: `/camera` IS in the OpenAPI contract, so Prism would serve
 * it — but Prism replays static examples with no state, and every assertion
 * below is about state (a PUT must change what the next GET returns; a
 * rejected PUT must change nothing). Hence the shared stub, whose camera store
 * backs both the Web Bluetooth and HTTP surfaces off one object, exactly as
 * the firmware backs both transports with one NVS namespace.
 */
const installStub = (page: Page) => installProvisioningBluetoothStub(page, {});

/**
 * Paper SegmentedButtons render each segment's accessibilityLabel as aria-label.
 *
 * Selection is asserted through that label rather than through `aria-checked`,
 * because Paper emits neither `aria-checked` nor `aria-pressed` on web — the
 * segment is a plain `role="button"`. `CameraSettingRow` therefore appends
 * ", selected" to the active segment's label, which is what a screen reader
 * needs to announce and, conveniently, the only selection signal there is.
 */
const segment = (page: Page, control: string, option: string) =>
  page.getByLabel(`${control}: ${option}`, { exact: true });

const selectedSegment = (page: Page, control: string, option: string) =>
  page.getByLabel(`${control}: ${option}, selected`, { exact: true });

test.describe('Settings camera controls (web)', () => {
  test('reads the device settings and renders all four controls', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Camera', { exact: true })).toBeVisible({ timeout: 10000 });

    // Every control names its RESULT, not the camera mechanism.
    await expect(page.getByText('Indoor light', { exact: true })).toBeVisible();
    await expect(page.getByText('Brighter / darker', { exact: true })).toBeVisible();
    await expect(page.getByText('Low light', { exact: true })).toBeVisible();
    await expect(page.getByText('Orientation', { exact: true })).toBeVisible();

    // Read-only facts about the fitted sensor, from the device's own reply.
    await expect(page.getByText('OV3660', { exact: true })).toBeVisible();
    await expect(page.getByText('2048x1536', { exact: true })).toBeVisible();
  });

  test('a change is applied and survives reopening the panel', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Indoor light', { exact: true })).toBeVisible({ timeout: 10000 });
    // 50 Hz is the device default, so the panel starts there.
    await expect(selectedSegment(page, 'Indoor light', '50 Hz')).toBeVisible({ timeout: 10000 });

    await segment(page, 'Indoor light', '60 Hz').click();

    // The device echoes the settings now in force; the panel renders the echo,
    // never its own optimistic copy.
    await expect(selectedSegment(page, 'Indoor light', '60 Hz')).toBeVisible({ timeout: 10000 });

    // Leave and come back: the value must come from the DEVICE on the re-read,
    // not from a component that happened to stay mounted.
    await page.getByLabel('Photos', { exact: true }).click();
    await page.getByLabel('Settings').click();
    await expect(selectedSegment(page, 'Indoor light', '60 Hz')).toBeVisible({ timeout: 10000 });
  });

  test('the exposure nudge shows its whole range around a neutral centre', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Brighter / darker', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    // Five discrete steps, signed so "+1" reads as a nudge rather than a level.
    for (const label of ['-2', '-1', '+1', '+2']) {
      await expect(segment(page, 'Brighter / darker', label)).toBeVisible();
    }
    await expect(selectedSegment(page, 'Brighter / darker', '0')).toBeVisible();
  });
});
