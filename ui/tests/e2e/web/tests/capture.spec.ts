import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
} from './helpers/provisioning-stub';

/**
 * Image capture over both transports the web app can reach.
 *
 * Bluetooth: the `CAPTURE` opcode with the result arriving as a `PHOTO:<id>`
 * Status token — no preview card exists in this mode by design.
 * Rejoin network: `POST /capture` with the id in the response body, then the
 * preview `<img>` fetching `GET /photos/<id>` over the same surface.
 *
 * SoftAP capture stays hardware territory (`wifi-ap-photo.yaml` on Android) —
 * `isLocalNetworkJoinSupported()` is false in a browser, so Direct connection
 * is unreachable here by construction.
 *
 * The `<img>` load does NOT go through the in-page `window.fetch` patch the
 * stub installs, so this spec serves `GET /photos/<id>` with `page.route()` —
 * a real (tiny) JPEG, because react-native-web only fires `onLoad` for bytes
 * the decoder accepts.
 */
const installStub = (page: Page) => installProvisioningBluetoothStub(page, { exclusiveHttp: true });

const STA_IP = '192.168.4.42';

// Smallest JPEG the decoders accept: 1×1 px, baseline, generated once and
// inlined so the spec stays self-contained. Playwright runs this file in Node,
// but it is typechecked by the APP's tsconfig (no `@types/node`), so Buffer is
// reached through globalThis with a minimal local shape — `never` keeps the
// value assignable to `route.fulfill`'s Buffer-typed `body` without the types.
type NodeBufferCtor = { from(data: string, encoding: string): never };
const TINY_JPEG = (globalThis as unknown as { Buffer: NodeBufferCtor }).Buffer.from(
  '/9j/4AAQSkZJRgABAQEAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof' +
    'Hh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAAB' +
    'AAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
);

const captureButton = (page: Page) => page.getByLabel('Take a photo', { exact: true });

async function openPhotos(page: Page) {
  await page.getByLabel('Photos', { exact: true }).click();
  await expect(captureButton(page)).toBeVisible({ timeout: 10000 });
}

test.describe('Image capture per transport', () => {
  test('captures over Bluetooth via the CAPTURE opcode', async ({ page }) => {
    await installStub(page);
    await addBleDeviceAndOpenSettings(page);
    await expect(page.getByLabel('Bluetooth Connected').first()).toBeVisible({ timeout: 30000 });

    await openPhotos(page);
    // Bluetooth mode has no preview to be in any state of — the card must be
    // absent, not explaining itself (the screen is the one possible action).
    await expect(page.getByText('No photo yet', { exact: false })).toHaveCount(0);

    await captureButton(page).click();
    // The stub answers PHOTO:1; success is the spinner resolving back into the
    // button with no failure line. (The id is invisible in this mode — there
    // is deliberately nothing else to assert on.)
    await expect(captureButton(page)).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Capture failed', { exact: false })).toHaveCount(0);
  });

  test('captures over Rejoin network via POST /capture and previews the photo', async ({
    page,
  }) => {
    await installStub(page);
    // The preview <img> bypasses the fetch patch — serve its GET /photos/<id>
    // here. Route BEFORE the capture so the first load already resolves.
    await page.route(`http://${STA_IP}/photos/*`, (route) =>
      route.fulfill({ status: 200, contentType: 'image/jpeg', body: TINY_JPEG }),
    );
    await addBleDeviceAndOpenSettings(page);
    await joinHomeNetwork(page);
    await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 30000 });

    await openPhotos(page);
    // Wi-Fi mode owns the preview; before any capture it reports the empty state.
    await expect(page.getByText('No photo yet', { exact: false })).toBeVisible({
      timeout: 10000,
    });

    await captureButton(page).click();
    // POST /capture returned {"id":1}; the preview card fetches the JPEG over
    // the routed surface and the accessible image is the proof the whole
    // capture → store → fetch loop closed.
    await expect(page.getByLabel('Latest photo from baby-001')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Capture failed', { exact: false })).toHaveCount(0);
    await expect(page.getByText('Could not load the photo.', { exact: true })).toHaveCount(0);
  });
});
