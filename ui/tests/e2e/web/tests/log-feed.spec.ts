import { test, expect } from '@playwright/test';
import {
  addBleDeviceAndOpenSettings,
  installProvisioningBluetoothStub,
} from './helpers/provisioning-stub';

/**
 * The device log feed: enabled from Settings, read on its own `/logs` page.
 *
 * The stub pushes three lines on START — a full bunyan record, the Logger's
 * short internal variant (no name/hostname/pid), and a truncated one. All three
 * must reach the page: the BLE framing contract is explicitly
 * lossy-but-never-corrupt, so dropping the unparseable line would hide exactly
 * the incident someone turned streaming on to see.
 *
 * The rail entry is a LINK now, not a popover trigger — there is no close
 * button, and leaving means navigating somewhere else.
 */
test.describe('Log feed', () => {
  test('appears in the rail only once streaming is on, and reads every line shape', async ({
    page,
  }) => {
    await installProvisioningBluetoothStub(page, { exclusiveHttp: true });
    await addBleDeviceAndOpenSettings(page);

    // The rail entry is a READER — it does not exist until Settings turns
    // streaming on, and it can never turn it off.
    await expect(page.getByLabel('Open device logs')).toHaveCount(0);

    const toggle = page.getByLabel('Toggle log streaming for baby-001');
    await expect(toggle).toBeVisible({ timeout: 15000 });
    await toggle.click();

    const logsButton = page.getByLabel('Open device logs');
    await expect(logsButton).toBeVisible({ timeout: 15000 });

    await logsButton.click();

    // Parsed lines render their message; the truncated one survives as raw text
    // rather than being dropped.
    await expect(page.getByText('connected to HomeWiFi')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('SD write incomplete: 12/512 bytes')).toBeVisible();
    await expect(page.getByText('{"level":30,"tag":"CAM","msg":"capturing fra')).toBeVisible();

    // Level comes from the record, not from a guess: the short variant is an
    // ERROR and the full one an INFO.
    await expect(page.getByText('ERROR', { exact: true })).toBeVisible();
    await expect(page.getByText('INFO', { exact: true })).toBeVisible();

    // Export is offered from the top of the page once there is anything to
    // export, per the feature's "exported from the top of this menu".
    await expect(page.getByLabel('Export')).toBeVisible();

    // Leaving is navigation, not dismissal: the rail's Settings destination
    // takes over the content column and the lines are no longer on screen.
    await page.getByLabel('Settings').click();
    await expect(page.getByText('Selected device')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('connected to HomeWiFi')).toHaveCount(0);

    // ...and the feed is still there when we come back — the buffer outlives
    // the page, which is the whole reason it lives in a store.
    await logsButton.click();
    await expect(page.getByText('connected to HomeWiFi')).toBeVisible({ timeout: 10000 });
  });
});
