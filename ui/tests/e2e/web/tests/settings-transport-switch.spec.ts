import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
} from './helpers/provisioning-stub';

/**
 * Connection-mode switching on the WEB app, and the EXCLUSIVITY INVARIANT it
 * rides on: exactly one radio stack is up, so the HTTP surface exists only
 * while Wi-Fi is the active transport and dies the moment Bluetooth takes over.
 *
 * Web flow under test: a Bluetooth device added over (stubbed) Web Bluetooth →
 * Settings shows the connection-mode picker → the household network is reached
 * by provisioning (scan, pick, password — the device stores no credentials, so
 * there is nothing to rejoin and `SWITCH:wifi` is refused). The return to
 * Bluetooth is NOT available on web (Web Bluetooth cannot reconnect by
 * address), so the picker disables it — asserted here.
 *
 * The modal and the form itself are `settings-wifi-provisioning.spec.ts`'s job.
 * What is unique here is the transport ledger on either side of the journey.
 *
 * STUBBING CHOICE (deliberate): the Docker app points EXPO_PUBLIC_API_URL at
 * Prism (http://prism:4010), and POST /bluetooth IS in the OpenAPI contract so
 * Prism would serve it — but Prism replays static examples with no state, and
 * this journey is ALL state (HTTP must be dead while the device is on
 * Bluetooth, alive after the join, and the POST must change what the next GET
 * returns). Hence the shared stub in `exclusiveHttp` mode: one closure backs
 * both wire surfaces — the invariant Prism structurally cannot express.
 */
const installStub = (page: Page, opts: { failConnect?: boolean } = {}) =>
  installProvisioningBluetoothStub(page, { ...opts, exclusiveHttp: true });

/** The picker's segments (Paper SegmentedButtons → aria-label on web). */
const bluetoothSegment = (page: Page) => page.getByLabel('Bluetooth', { exact: true });
const networkSegment = (page: Page) => page.getByLabel('Rejoin network', { exact: true });

const SWITCH_FAILED = 'Could not switch connection mode. The device kept its current mode.';

test.describe('Settings connection-mode switch (web, STA-only)', () => {
  test('Bluetooth → network by provisioning; the return to Bluetooth is disabled on web', async ({
    page,
  }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);

    // A BLE-added device starts on Bluetooth: the picker renders both segments,
    // and the single-glyph rule shows Bluetooth only.
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await expect(bluetoothSegment(page)).toBeVisible();
    await expect(networkSegment(page)).toBeVisible();
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel('Wi-Fi Connected')).toHaveCount(0);
    // …and no Wi-Fi surface: pairing over Bluetooth never offers provisioning.
    await expect(page.getByText('Set up Wi-Fi')).toHaveCount(0);

    // Web is STA-only: a browser cannot join a SoftAP, so the hotspot row never
    // exists here. The join itself is a provisioning run.
    await joinHomeNetwork(page);

    // Stub: CONNECT: → CONNECTED:STA → WIFI_READY, and /status starts
    // answering. The switch resolves, the modal closes itself, and Settings
    // shows a single Wi-Fi glyph.
    await expect(page.getByText('Switching to Wi-Fi…')).toHaveCount(0, { timeout: 20000 });
    await expect(page.getByText('Joining the device hotspot')).toHaveCount(0);
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel('Bluetooth Connected')).toHaveCount(0);
    // Nothing was refused on the way: a regression that reinstated the
    // `SWITCH:wifi` write would surface here, because the stub refuses it.
    await expect(page.getByText(SWITCH_FAILED)).toHaveCount(0);
    // The result of the connection now has its own read-only section.
    await expect(page.getByText('IP address', { exact: true })).toBeVisible({ timeout: 10000 });

    // Wi-Fi → Bluetooth is disabled on web: the segment is inert (a forced click
    // does nothing) and the device stays on Wi-Fi. Web Bluetooth cannot
    // reconnect by address to finish the switch.
    await bluetoothSegment(page).click({ force: true });
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible();
    await expect(page.getByLabel('Bluetooth Connected')).toHaveCount(0);
    await expect(page.getByText('Switching to Bluetooth…')).toHaveCount(0);
    await expect(page.getByText(SWITCH_FAILED)).toHaveCount(0);
    // The IP readout stays — still the Wi-Fi side.
    await expect(page.getByText('IP address', { exact: true })).toBeVisible();
  });

  test('a refused join fails in place and the device stays on Bluetooth', async ({ page }) => {
    // The failure that can still happen: the credentials were wrong, so the
    // device answers WIFI_FAILED. (`SWITCH_FAILED:wifi` no longer occurs — the
    // app stopped sending the opcode that produced it.)
    await installStub(page, { failConnect: true });
    await addBleDeviceAndOpenSettings(page);

    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await joinHomeNetwork(page);

    // The modal stays open on the form; web is STA-only, so there is no hotspot
    // retry, and the device is still on Bluetooth behind it — the exclusivity
    // ledger must not have moved for a join that never happened.
    await expect(page.getByText('Set up Wi-Fi')).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel('Retry hotspot')).toHaveCount(0);
    await expect(page.getByLabel('Wi-Fi Connected')).toHaveCount(0);
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible();

    // Cancel abandons the attempt entirely: modal gone, picker usable again.
    await page.getByLabel('Cancel', { exact: true }).click();
    await expect(page.getByText('Set up Wi-Fi')).toHaveCount(0);
    await expect(page.getByText(SWITCH_FAILED)).toHaveCount(0);
    await expect(networkSegment(page)).toBeVisible();
  });
});
