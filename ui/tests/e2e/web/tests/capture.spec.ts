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

/**
 * Photo routing for both levels of detail.
 *
 * A URL PREDICATE rather than a glob: the two levels differ only by the `size`
 * query parameter, and Playwright's glob support has changed how it treats `?`
 * between versions. A predicate lets each level get its own body, its own
 * delay and its own request count, with no ambiguity.
 *
 * Every level carries `X-Photo-Size`, which is what the app reads to tell a
 * genuine preview from the device substituting the full photo.
 */
type PhotoRouteOptions = {
  /** Override the level reported for `?size=preview`. Default `preview`. */
  previewLevel?: 'preview' | 'full';
  /** Answer `?size=preview` with this status instead of 200. */
  previewStatus?: number;
  /** Answer the full-resolution URL with this status instead of 200. */
  fullStatus?: number;
  /** Hold the full-resolution response until the returned latch is released. */
  holdFull?: boolean;
};

type PhotoRoutes = {
  counts: { preview: number; full: number };
  releaseFull: () => void;
  reset: () => void;
};

async function routePhotos(page: Page, options: PhotoRouteOptions): Promise<PhotoRoutes> {
  const counts = { preview: 0, full: 0 };
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  await page.route(
    (url) => url.host === STA_IP && url.pathname.startsWith('/photos/'),
    async (route, request) => {
      const isPreview = new URL(request.url()).searchParams.get('size') === 'preview';
      if (isPreview) {
        counts.preview += 1;
        const status = options.previewStatus ?? 200;
        if (status !== 200) {
          await route.fulfill({ status, contentType: 'application/json', body: '{}' });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'image/jpeg',
          headers: { 'X-Photo-Size': options.previewLevel ?? 'preview' },
          body: TINY_JPEG,
        });
        return;
      }

      counts.full += 1;
      const status = options.fullStatus ?? 200;
      if (options.holdFull) {
        await gate;
      }
      if (status !== 200) {
        await route.fulfill({ status, contentType: 'application/json', body: '{}' });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'image/jpeg',
        headers: { 'X-Photo-Size': 'full' },
        body: TINY_JPEG,
      });
    },
  );

  return {
    counts,
    releaseFull: () => release(),
    reset: () => {
      counts.preview = 0;
      counts.full = 0;
    },
  };
}

/** Drive a Wi-Fi-mode device to the Photos screen with a photo captured. */
async function captureOnWifi(page: Page) {
  await addBleDeviceAndOpenSettings(page);
  await joinHomeNetwork(page);
  await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 30000 });
  await openPhotos(page);
  await captureButton(page).click();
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
    await routePhotos(page, {});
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

/**
 * Two-tier preview, as the app actually ships.
 *
 * `LOAD_FULL_PHOTO` (ui/src/constants/photos.ts) currently defaults to FALSE,
 * so the app requests the preview level and stops there. The full-resolution
 * leg is live, contract-required code and is exercised in full by the jest
 * suite (`src/screens/__tests__/photos-screen.test.tsx`, which can flip the
 * flag per test) — a compiled-in constant cannot be flipped from the browser,
 * so this suite covers the shipped default and the contract surface that the
 * default still touches: the `size` query parameter, `X-Photo-Size`, and the
 * device's freedom to substitute the full photo for a preview request.
 *
 * If the default is ever flipped on, the four scenarios below invert and the
 * pre-flip versions are in this file's history.
 */
test.describe('Two-tier photo preview', () => {
  test('shows the preview and asks for nothing else', async ({ page }) => {
    await installStub(page);
    const routes = await routePhotos(page, {});
    await captureOnWifi(page);

    // A recognisable picture, and no spinner left in front of it.
    await expect(page.getByLabel('Latest photo from baby-001')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Loading photo…', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Could not load the photo.', { exact: true })).toHaveCount(0);

    // A settled preview is the TERMINAL state while the flag is off, so
    // neither progress affordance may survive. This is the regression guard
    // for the state machine: without it the card strands under a permanent
    // "loading the full photo" badge.
    await expect(page.getByLabel('Loading the full photo…')).toHaveCount(0);
    await expect(page.getByLabel('Load the full photo')).toHaveCount(0);

    expect(routes.counts.full).toBe(0);
  });

  test('requests the preview level only, at the contract URL', async ({ page }) => {
    await installStub(page);
    const seen: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.host === STA_IP && url.pathname.startsWith('/photos/')) {
        seen.push(url.pathname + url.search);
      }
    });
    await routePhotos(page, {});
    await captureOnWifi(page);
    await expect(page.getByLabel('Latest photo from baby-001')).toBeVisible({ timeout: 20000 });

    // Exactly the contract's `?size=preview`, and nothing at the
    // un-parameterised URL. The full level keeping NO query string is what
    // makes every pre-existing cache entry and client contract stay valid,
    // which is why its absence is asserted rather than just its count.
    // The accessible image wrapper mounts before its network request starts.
    // Wait for the contract request itself before inspecting the request log.
    await expect.poll(() => seen).toContain('/photos/1?size=preview');
    expect(seen).not.toContain('/photos/1');
  });

  test('displays full-resolution bytes the device substitutes for a preview', async ({ page }) => {
    // The contract lets the device answer a preview request with the full
    // photo (`X-Photo-Size: full`) when it cannot produce a preview — the user
    // must never meet an error that only exists because of this feature.
    // Independent of the flag: whatever came back is simply displayed.
    await installStub(page);
    await routePhotos(page, { previewLevel: 'full' });
    await captureOnWifi(page);

    await expect(page.getByLabel('Latest photo from baby-001')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Could not load the photo.', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Loading the full photo…')).toHaveCount(0);
  });

  test('reports a failure, with retry, when the preview cannot be fetched', async ({ page }) => {
    // With the flag off the preview is the ONLY source, so its failure is a
    // hard failure rather than something the full leg quietly covers. Honest,
    // recoverable, and never a silent blank card.
    await installStub(page);
    await routePhotos(page, { previewStatus: 503 });
    await captureOnWifi(page);

    await expect(page.getByText('Could not load the photo.', { exact: true })).toBeVisible({
      timeout: 30000,
    });
    await expect(page.getByLabel('Retry')).toBeVisible();
    await expect(captureButton(page)).toBeVisible();
  });
});
