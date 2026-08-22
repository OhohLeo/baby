import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
} from './helpers/provisioning-stub';

/**
 * The user is never offered a mode that cannot work from where the device is.
 *
 * Two independent rules produce the same visible outcome — the option is ABSENT
 * rather than disabled — and this spec pins both, because a disabled control
 * reads as "not yet" while these are not reachable at all:
 *
 *  1. **Platform.** A browser cannot join a SoftAP, so `Direct connection` never
 *     appears on web. This used to be a silent platform sniff inside the switch
 *     orchestration choosing the route for the user.
 *  2. **Position.** Both Wi-Fi modes are entered by a BLE write, and BLE is torn
 *     down while either is up — so from Wi-Fi the OTHER Wi-Fi mode has no
 *     channel left to ask over. The route between them passes through Bluetooth,
 *     and the hint has to say so.
 */
const installStub = (page: Page) => installProvisioningBluetoothStub(page, { exclusiveHttp: true });

const offSegment = (page: Page) => page.getByLabel('No connection', { exact: true });
const bluetoothSegment = (page: Page) => page.getByLabel('Bluetooth', { exact: true });
const directSegment = (page: Page) => page.getByLabel('Direct connection', { exact: true });
const networkSegment = (page: Page) => page.getByLabel('Rejoin network', { exact: true });

const SWAP_HINT =
  'To use the other Wi-Fi option, switch to Bluetooth first — the camera only accepts a Wi-Fi change over Bluetooth.';
const BLUETOOTH_WEB_UNAVAILABLE =
  'Switching back to Bluetooth isn’t available in the web app. Open the mobile app to return the camera to Bluetooth.';
const DIRECT_UNAVAILABLE =
  'Direct connection is unavailable here — this app cannot join the camera’s Wi-Fi itself. Use Rejoin network instead.';

test.describe('Connection mode — which options exist', () => {
  test('on Bluetooth: no connection, Bluetooth and Rejoin network; Direct absent with a reason', async ({
    page,
  }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    await expect(offSegment(page)).toBeVisible();
    await expect(bluetoothSegment(page)).toBeVisible();
    await expect(networkSegment(page)).toBeVisible();

    // Rule 1: the browser cannot join a hotspot, so the mode is not offered —
    // and the app says why instead of quietly substituting the other route.
    await expect(directSegment(page)).toHaveCount(0);
    await expect(page.getByText(DIRECT_UNAVAILABLE)).toBeVisible();

    // Nothing is missing for positional reasons yet, so that hint stays away.
    await expect(page.getByText(SWAP_HINT)).toHaveCount(0);
  });

  test('on Rejoin network: Direct still absent, and the Bluetooth detour is stated', async ({
    page,
  }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByText('Connection mode', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Getting onto Wi-Fi is a provisioning run now — scan, pick, password.
    await joinHomeNetwork(page);
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 30000 });

    // The active Wi-Fi mode stays listed (current selection); No connection is
    // still offered. Bluetooth stays VISIBLE but is disabled here: on web the
    // switch back to Bluetooth cannot complete (no Web Bluetooth reconnect by
    // address), so it is offered disabled with an explanation.
    await expect(networkSegment(page)).toBeVisible();
    await expect(offSegment(page)).toBeVisible();
    await expect(bluetoothSegment(page)).toBeVisible();
    await expect(directSegment(page)).toHaveCount(0);

    // The web hint is shown; the swap hint's advice ("switch to Bluetooth
    // first") is impossible on web, so it is suppressed in its favour.
    await expect(page.getByText(BLUETOOTH_WEB_UNAVAILABLE)).toBeVisible();
    await expect(page.getByText(SWAP_HINT)).toHaveCount(0);
  });
});
