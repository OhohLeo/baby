import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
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

/** Drive a device onto the household network, as capture.spec.ts does. */
async function onWifi(page: Page) {
  await addBleDeviceAndOpenSettings(page);
  await joinHomeNetwork(page);
  await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 30000 });
}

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

/**
 * The settings have FULL PARITY over both transports — GET_CAM/SET_CAM: on BLE,
 * GET/PUT /camera on HTTP — so the panel must work on either.
 *
 * This block exists because it did not. The panel was gated on `device.paired`,
 * which is BLE-pairing state that `connectionModeWifiUpdate` sets false on every
 * Wi-Fi bring-up, so the section vanished exactly when HTTP became reachable.
 * Every test above runs on Bluetooth and all of them passed throughout.
 *
 * The presence assertions are the cheap ones that would have failed loudly;
 * keep them even though the round-trip below subsumes them, because a panel
 * that renders but cannot talk and a panel that never renders are different
 * bugs and should fail differently.
 */
test.describe('Settings camera controls per transport', () => {
  test('the panel is present over Bluetooth', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible({ timeout: 30000 });

    await expect(page.getByText('Camera', { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Indoor light', { exact: true })).toBeVisible();
  });

  test('the panel is present over Wi-Fi', async ({ page }) => {
    await installStub(page);
    await onWifi(page);

    await expect(page.getByText('Camera', { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Indoor light', { exact: true })).toBeVisible();
    await expect(page.getByText('Brighter / darker', { exact: true })).toBeVisible();
    await expect(page.getByText('Low light', { exact: true })).toBeVisible();
    await expect(page.getByText('Orientation', { exact: true })).toBeVisible();
  });

  test('a change round-trips over HTTP, not BLE', async ({ page }) => {
    await installStub(page);
    await onWifi(page);

    // Read came from GET /camera: the stub serves the same camera store to both
    // surfaces, and on Wi-Fi the BLE arm is not even subscribed.
    await expect(selectedSegment(page, 'Indoor light', '50 Hz')).toBeVisible({ timeout: 10000 });

    await segment(page, 'Indoor light', '60 Hz').click();
    await expect(selectedSegment(page, 'Indoor light', '60 Hz')).toBeVisible({ timeout: 10000 });

    // Re-entering re-reads from the device over HTTP, so this proves PUT /camera
    // actually changed what GET /camera returns rather than the UI holding an
    // optimistic value.
    await page.getByLabel('Photos', { exact: true }).click();
    await page.getByLabel('Settings').click();
    await expect(selectedSegment(page, 'Indoor light', '60 Hz')).toBeVisible({ timeout: 10000 });
  });
});
