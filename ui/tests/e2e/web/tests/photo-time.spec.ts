import { test, expect, Page, Route } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  CLOCK_SET_EXAMPLE,
  installProvisioningBluetoothStub,
  joinHomeNetwork,
  startDeviceHttpServer,
  STUB_STA_IP,
  type DeviceHttpServer,
} from './helpers/provisioning-stub';
import { TINY_JPEG } from './helpers/photo-bytes';

/**
 * Dated photos (feature 2026-12-13-1137-cfb2f3e2-rtc-photo-time, ui_spec §6).
 *
 * The phone hands the device its clock on every Wi-Fi connection
 * (`POST /clock`, bodiless), the device echoes the resulting `ClockState`, and
 * the library dates each photo by its `taken_at` when the device reported one
 * — falling back silently to "first seen" when it did not.
 *
 * Device answers are the VERBATIM examples of `contracts/http/openapi.yaml`.
 * The contract is not in the runner image, so they are copied here with the
 * path they come from; a contract edit that changes them must change these.
 *
 * Every formatted time below depends on the zone, so it is pinned: Paris, in
 * English.
 */
test.use({ timezoneId: 'Europe/Paris', locale: 'en-US' });

/**
 * `GET /photos` 200 example, verbatim
 * (`paths./photos.get.responses.200.content.application/json.example`):
 * 447 taken 10:37:00Z (11:37 Paris), 446 taken 10:33:07Z (11:33 Paris), 445
 * undated.
 */
const PHOTOS_EXAMPLE = {
  latest: 447,
  photos: [
    { id: 447, bytes: 412300, taken_at: 1765622220 },
    { id: 446, bytes: 398112, taken_at: 1765621987 },
    { id: 445, bytes: 421904 },
  ],
};

const isDevice = (url: URL) => url.host === STUB_STA_IP;

/** Serve the index example (whatever the query) and every photo as a tiny JPEG. */
async function routePhotosExample(page: Page) {
  await page.route(
    (url) => isDevice(url) && url.pathname === '/photos',
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(PHOTOS_EXAMPLE),
      }),
  );
  await page.route(
    (url) => isDevice(url) && url.pathname.startsWith('/photos/'),
    (route, request) =>
      route.fulfill({
        status: 200,
        contentType: 'image/jpeg',
        headers: {
          'X-Photo-Size':
            new URL(request.url()).searchParams.get('size') === 'preview' ? 'preview' : 'full',
        },
        body: TINY_JPEG,
      }),
  );
}

/** Route `POST /clock` and count every attempt the app makes. */
async function routeClock(page: Page, answer: (route: Route) => Promise<void>) {
  const calls = { post: 0 };
  await page.route(
    (url) => isDevice(url) && url.pathname === '/clock',
    async (route, request) => {
      if (request.method() === 'POST') calls.post += 1;
      await answer(route);
    },
  );
  return calls;
}

const answerExample = (route: Route) =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(CLOCK_SET_EXAMPLE),
  });

/** BLE-pair, then provision onto Wi-Fi; resolves once the link is up. */
async function reachWifi(page: Page) {
  await addBleDeviceAndOpenSettings(page);
  await joinHomeNetwork(page);
  await expect(page.getByLabel('Wi-Fi Connected').first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('IP address', { exact: true })).toBeVisible({ timeout: 10000 });
}

const openLibrary = (page: Page) => page.getByLabel('Library', { exact: true }).click();
const tileLabel = (page: Page, pattern: RegExp) => page.getByLabel(pattern);

test.describe('01_system_ready', () => {
  test.describe('preflight', () => {
    let device: DeviceHttpServer;

    test.beforeEach(async () => {
      // `not-found`: the device answers OPTIONS with a 404, so ANY preflight
      // would make the browser drop the POST — the set only lands if none is sent.
      device = await startDeviceHttpServer({ preflight: 'not-found' });
    });
    test.afterEach(async () => {
      await device.close();
    });

    test('sets the device clock on Wi-Fi connect without a preflight', async ({ page }) => {
      await installProvisioningBluetoothStub(page, {
        exclusiveHttp: true,
        httpVia: 'network',
        staIp: device.address,
      });
      await addBleDeviceAndOpenSettings(page);
      await joinHomeNetwork(page);

      // The echo is what puts the row on screen, so once it shows, the set has
      // been sent AND answered.
      await expect(page.getByText(/Dec 13.*12:30/)).toBeVisible({ timeout: 30000 });
      const nowS = Date.now() / 1000;
      const pageOffset = await page.evaluate(() => -new Date().getTimezoneOffset());

      const clockRequests = device.requests.filter((r) => r.path === '/clock');
      expect(clockRequests.map((r) => r.method)).toEqual(['POST']);
      const [set] = clockRequests;
      expect(Math.abs(Number(set.query.utc) - nowS)).toBeLessThanOrEqual(60);
      expect(Number(set.query.utc_offset)).toBe(pageOffset);
      expect([60, 120]).toContain(pageOffset);
      // Bodiless on purpose (openapi "BODILESS ON PURPOSE").
      expect(set.body).toBe('');
      expect(set.contentType).toBeUndefined();
    });
  });

  test('shows the device clock in Settings', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
    await routeClock(page, answerExample);

    await reachWifi(page);

    await expect(page.getByText('Device clock', { exact: true })).toBeVisible({ timeout: 10000 });
    // 1765625400 = 2025-12-13T11:30:00Z = Dec 13, 12:30 PM in Paris.
    await expect(page.getByText(/Dec 13.*12:30/)).toBeVisible();
    await expect(page.getByText('Not set', { exact: true })).toHaveCount(0);
  });
});

test.describe('02_nominal_capture', () => {
  test('groups and labels photos by their capture date', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
    await routeClock(page, answerExample);
    await routePhotosExample(page);

    await reachWifi(page);
    await openLibrary(page);

    // The year shows because it is not the run's year; the day text is matched
    // loosely, the time exactly.
    const t447 = tileLabel(page, /^Photo #447, .*Dec 13, 2025 11:37 AM,/);
    const t446 = tileLabel(page, /^Photo #446, .*Dec 13, 2025 11:33 AM,/);
    await expect(t447).toBeVisible({ timeout: 20000 });
    await expect(t446).toBeVisible();

    const dayHeader = page.getByText(/Dec 13, 2025/);
    await expect(dayHeader).toBeVisible();
    // Both dated photos sit under that header.
    const headerBox = await dayHeader.boundingBox();
    const box447 = await t447.boundingBox();
    const box446 = await t446.boundingBox();
    expect(headerBox && box447 && box446).toBeTruthy();
    expect(box447!.y).toBeGreaterThan(headerBox!.y);
    expect(box446!.y).toBeGreaterThan(headerBox!.y);
  });
});

test.describe('03_robustness_and_limits', () => {
  test('an undated photo falls back silently', async ({ page }) => {
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
    await routeClock(page, answerExample);
    await routePhotosExample(page);

    await reachWifi(page);
    await openLibrary(page);

    // 445 carries no `taken_at`: dated when the app first learned of it — now.
    const t445 = tileLabel(page, /^Photo #445, Today /);
    await expect(t445).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Today', { exact: true })).toBeVisible();
    const datedHeader = page.getByText(/Dec 13, 2025/);
    await expect(datedHeader).toBeVisible();
    // The fallback day is its own group, and the undated tile is not under the
    // dated header (newest day first).
    const t445Box = await t445.boundingBox();
    const datedBox = await datedHeader.boundingBox();
    expect(t445Box && datedBox).toBeTruthy();
    expect(t445Box!.y).toBeLessThan(datedBox!.y);

    // No marker of any kind on any tile.
    await expect(page.getByLabel(/^Photo #/)).toHaveCount(3);
    await expect(page.getByLabel(/^Photo #.*(approx|undated|unknown)/i)).toHaveCount(0);
  });

  for (const [name, answer] of [
    [
      'unsupported (404)',
      (route: Route) =>
        route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'not found' }),
        }),
    ],
    ['lost (network error)', (route: Route) => route.abort('connectionrefused')],
  ] as const) {
    test(`a failed or unsupported clock set is silent — ${name}`, async ({ page }) => {
      await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
      const calls = await routeClock(page, answer);
      await routePhotosExample(page);

      await reachWifi(page);
      await expect.poll(() => calls.post, { timeout: 10000 }).toBe(1);

      // Nothing about the clock anywhere on Settings: no row, no error copy.
      await expect(page.getByText(/clock/i)).toHaveCount(0);

      // The library keeps working.
      await openLibrary(page);
      await expect(tileLabel(page, /^Photo #447,/)).toBeVisible({ timeout: 20000 });
      await expect(tileLabel(page, /^Photo #446,/)).toBeVisible();
      await expect(tileLabel(page, /^Photo #445,/)).toBeVisible();
      await expect(page.getByText(/clock/i)).toHaveCount(0);
      // No Notification Center entry for it. The bell itself is always there by
      // now (pairing records its own entry), so open the panel and gate on that
      // entry having rendered before asserting nothing about the clock is listed.
      await page.getByLabel('Open notifications').click();
      await expect(page.getByLabel('Remove notification').first()).toBeVisible({
        timeout: 10000,
      });
      await expect(page.getByText(/clock/i)).toHaveCount(0);

      // One attempt, never retried in a loop (openapi `POST /clock`, "WHEN").
      expect(calls.post).toBe(1);
    });
  }
});
