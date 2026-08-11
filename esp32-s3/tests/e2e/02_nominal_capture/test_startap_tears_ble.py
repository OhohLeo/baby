"""
E2E witness — every Wi-Fi bring-up fully retires BLE (exclusivity invariant).

exclusive-energy-modes, feature.md AC #3/#6: while any Wi-Fi transport is
active, BLE is FULLY torn down — `finalizeWifiBringUp()` runs
`bleConnectivity::teardown()` (NimBLE deinit) on every successful bring-up and
logs `wifi active: BLE torn down (exclusive)`. This replaces the old heuristic
SoftAP→BLE handoff: the teardown is unconditional now, so raising the AP must
(1) drop the live central and (2) leave the device UN-discoverable over BLE
for as long as the AP is up.

MEASUREMENT LIMITATION (documented on purpose): the test host cannot join the
SoftAP — cfg::SOFTAP_MAX_CLIENTS is 1 and a host association would lock out
the phone the Android suite needs — so `http://192.168.4.1` serving cannot be
probed from here. The serial-free observable that stands in for it is the BLE
side of the invariant: WIFI_READY:<192.168.4.x> arrived (the AP is up, IP
proves it) AND the BLE link dropped AND the device stopped advertising =
exclusivity held. The HTTP half is covered by the Maestro wifi-ap-photo
journey and the `_assert_serial` phase of tests.sh.

Leaves the device with a live SoftAP and no BLE. Self-heals: with no client
the AP expires after SOFTAP_IDLE_TIMEOUT_MS (160 s) and BLE advertising is
restored (see test_softap_idle_restores_ble.py, which continues this story).

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_STATUS,
    DEVICE_NAME,
    PAYLOAD_LINK_READY,
    _bleak_available,
    await_token,
    raise_softap,
)

try:
    from bleak import BleakClient, BleakScanner
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]
    BleakScanner = None  # type: ignore[assignment]

# The success notifies (CONNECTED:AP / WIFI_READY: / TRANSPORT:wifi_ap) are
# flushed BEFORE teardown (BLE_TEARDOWN_QUIESCE_MS 300 ms + BLE_NOTIFY_FLUSH_MS
# 1200 ms), then NimBLE deinit drops the link. 30 s is generous slack on top.
_TEARDOWN_DISCONNECT_TIMEOUT_S = 30.0

# A bounded scan that must NOT find the device. Long enough to span several
# advertising intervals if advertising were (wrongly) still on.
_NEGATIVE_SCAN_TIMEOUT_S = 10.0


@pytest.mark.asyncio
async def test_startap_tears_ble(real_ble_device, status_collector):
    """START_AP → WIFI_READY, then the BLE link drops and stays gone."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    disconnect_seen = asyncio.Event()

    def on_disconnected(client):
        disconnect_seen.set()

    async with BleakClient(
        real_ble_device, disconnected_callback=on_disconnected
    ) as client:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "No LINK_READY on connect"

        ip = await raise_softap(client, status_collector)
        assert ip.startswith("192.168.4."), f"Unexpected SoftAP IP: {ip!r}"

        # The EXPECTED teardown: the firmware deinits NimBLE at the bottom of
        # finalizeWifiBringUp(), which drops this central. Under the old mixed
        # model the link survived here — that survival is now a failure.
        try:
            await asyncio.wait_for(
                disconnect_seen.wait(), timeout=_TEARDOWN_DISCONNECT_TIMEOUT_S
            )
        except asyncio.TimeoutError:
            pytest.fail(
                "BLE central still connected "
                f"{_TEARDOWN_DISCONNECT_TIMEOUT_S}s after WIFI_READY — "
                "the exclusive teardown (`wifi active: BLE torn down "
                "(exclusive)`) did not run."
            )

    # No central can connect because no GATT surface exists: the device must
    # NOT be rediscoverable while the AP is up (deinit kills advertising too —
    # this is what distinguishes the exclusivity teardown from a mere
    # disconnect, after which advertising resumes).
    device = await BleakScanner.find_device_by_name(
        DEVICE_NAME, timeout=_NEGATIVE_SCAN_TIMEOUT_S
    )
    assert device is None, (
        f"Device '{DEVICE_NAME}' is still advertising while the SoftAP is up — "
        "BLE was not fully torn down (exclusivity invariant violated)."
    )
