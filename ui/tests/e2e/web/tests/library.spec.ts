import { test, expect, Page } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
} from './helpers/provisioning-stub';

/**
 * The photo library, against a device that holds an archive.
 *
 * Two wire surfaces, and they are reached differently. `GET /photos` — the
 * index — goes through `window.fetch`, which the provisioning stub patches but
 * does not handle, so it falls through to the network where `page.route` sees
 * it. `GET /photos/<id>` is an `<img>` load, which never went through `fetch`
 * at all. Both are served with `page.route` here, on a URL PREDICATE rather
 * than a glob: the index and a photo differ only by a path segment, the two
 * photo levels only by a query parameter, and Playwright's glob handling of
 * `?` has changed between versions.
 *
 * On web there is no filesystem, so the archive is a no-op and the app never
 * asks for a full photo: tiles settle at "preview only", which is the honest
 * web behaviour rather than a limitation of the test.
 *
 * What is NOT here: "the timeline keeps its shape across a mode switch". The
 * return to Bluetooth is disabled on web by design — Web Bluetooth only ever
 * prompts on a user gesture, and `settings-transport-switch.spec.ts` asserts
 * that disablement as the intended behaviour. The claim is covered where it can
 * be: `screens/__tests__/library-screen.test.tsx` constructs a Bluetooth device
 * against a populated index directly.
 */

const STA_IP = '192.168.4.42';

// Smallest JPEG the decoders accept: 1×1 px, baseline. react-native-web only
// fires `onLoad` for bytes the decoder accepts, so a placeholder body would
// leave every tile stuck at its placeholder. Typechecked by the APP's tsconfig
// (no `@types/node`), hence the minimal local Buffer shape.
type NodeBufferCtor = { from(data: string, encoding: string): never };
const TINY_JPEG = (globalThis as unknown as { Buffer: NodeBufferCtor }).Buffer.from(
  '/9j/4AAQSkZJRgABAQEAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof' +
    'Hh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAAB' +
    'AAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
);

type ArchiveRoutes = {
  counts: { index: number; preview: number; full: number };
};

/** Serve an archive of `size` photos, newest id first. */
async function routeArchive(page: Page, size: number): Promise<ArchiveRoutes> {
  const counts = { index: 0, preview: 0, full: 0 };
  const photos = Array.from({ length: size }, (_, i) => ({
    id: size - i,
    bytes: 400_000,
  }));

  await page.route(
    (url) => url.host === STA_IP && url.pathname === '/photos',
    async (route) => {
      counts.index += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ latest: size, photos }),
      });
    },
  );

  await page.route(
    (url) => url.host === STA_IP && url.pathname.startsWith('/photos/'),
    async (route, request) => {
      const isPreview = new URL(request.url()).searchParams.get('size') === 'preview';
      if (isPreview) {
        counts.preview += 1;
      } else {
        counts.full += 1;
      }
      await route.fulfill({
        status: 200,
        contentType: 'image/jpeg',
        headers: { 'X-Photo-Size': isPreview ? 'preview' : 'full' },
        body: TINY_JPEG,
      });
    },
  );

  return { counts };
}

const openLibrary = async (page: Page) => {
  await page.getByLabel('Library', { exact: true }).click();
};

/** A tile, by the state its accessible label reports. */
const tile = (page: Page, id: number, state: string) =>
  page.getByLabel(new RegExp(`^Photo #${id},.*${state}$`));

test.describe('photo library', () => {
  test('renders the archive as a day-grouped timeline', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
    const archive = await routeArchive(page, 6);

    await addBleDeviceAndOpenSettings(page);
    await joinHomeNetwork(page);
    await openLibrary(page);

    // Every photo is dated when the phone first learns of it, so a first sync
    // puts the whole archive on one day. That is the documented stopgap for a
    // device with no clock, and it is what the user actually sees.
    await expect(page.getByText('Today')).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel(/^Photo #6,/)).toBeVisible();
    await expect(page.getByLabel(/^Photo #1,/)).toBeVisible();
    expect(archive.counts.index).toBeGreaterThan(0);
  });

  test('fills a tile in from placeholder to preview', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
    await routeArchive(page, 3);

    await addBleDeviceAndOpenSettings(page);
    await joinHomeNetwork(page);
    await openLibrary(page);

    // Newest first, so photo 3 is the first the engine fetches.
    await expect(tile(page, 3, 'preview only')).toBeVisible({ timeout: 20000 });
  });

  test('never asks for a full photo on a platform that cannot keep one', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
    const archive = await routeArchive(page, 3);

    await addBleDeviceAndOpenSettings(page);
    await joinHomeNetwork(page);
    await openLibrary(page);

    await expect(tile(page, 3, 'preview only')).toBeVisible({ timeout: 20000 });
    // Each one would transfer 250-500 KB and store nothing.
    expect(archive.counts.full).toBe(0);
  });

  test('opens a photo full screen with its level in the footer', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
    await routeArchive(page, 3);

    await addBleDeviceAndOpenSettings(page);
    await joinHomeNetwork(page);
    await openLibrary(page);
    await tile(page, 3, 'preview only').click();

    await expect(page.getByText('Preview only · full photo queued')).toBeVisible({
      timeout: 10000,
    });
    await page.getByLabel('Close photo', { exact: true }).click();
    await expect(page.getByText('Preview only · full photo queued')).toBeHidden();
  });

  test('issues no photo request at all in Bluetooth mode', async ({ page }) => {
    // The acceptance criterion, not a nicety: the HTTP surface is down while
    // BLE is up, so a request is not merely wasteful, it is wrong.
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
    const archive = await routeArchive(page, 3);

    await addBleDeviceAndOpenSettings(page);
    await openLibrary(page);

    // Long enough that a running engine would have issued something.
    await page.waitForTimeout(3000);
    expect(archive.counts.index).toBe(0);
    expect(archive.counts.preview).toBe(0);
    expect(archive.counts.full).toBe(0);
  });
});
