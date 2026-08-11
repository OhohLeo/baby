"""
E2E witness — the SoftAP outlives the BLE link that raised it.

BLE is only the TRIGGER for the SoftAP; it is not its owner. Before this, any
BLE disconnect ran tearDownWifiAfterBleDisconnect() and pulled down SoftAP,
HTTP and mDNS unconditionally — which destroyed the journey the AP exists to
serve, because a phone joined to the AP is on the AP's subnet and therefore off
whatever network its BLE central shared. The AP now owns its own lifetime via
cfg::SOFTAP_IDLE_TIMEOUT_MS, reset by HTTP activity.

This is a BLE-only witness on purpose: it needs no phone and no Wi-Fi join, so
it can prove the firmware half of the SoftAP journey on its own. It deliberately
does NOT join the AP — cfg::SOFTAP_MAX_CLIENTS is 1, and a host association
would lock out the phone the Android suite needs.

Leaves the device with a live SoftAP, which self-heals: with no HTTP traffic it
expires after SOFTAP_IDLE_TIMEOUT_MS and the device then deep-sleeps.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    CHAR_STATUS,
    DEFAULT_SCAN_TIMEOUT,
    DEVICE_NAME,
    PAYLOAD_LINK_READY,
    _bleak_available,
)

try:
    from bleak import BleakClient, BleakScanner
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]
    BleakScanner = None  # type: ignore[assignment]


async def _await_token(collector, prefixes, timeout):
    """Wait for a notification starting with any of `prefixes`. None on timeout.

    Polls the collector's own `.notifications` list instead of using
    `wait_for_next()`, which is unusable for awaiting a SPECIFIC token: it
    returns only `notifications[-1]` (so a burst loses everything but the last —
    and raising the SoftAP emits CONNECTED:AP, WIFI_READY:<ip> and
    TRANSPORT:wifi_ap back to back), and on timeout it calls `pytest.fail()`,
    which raises a BaseException subclass that a caller cannot catch in order to
    retry. The collector already accumulates every notification, so scanning that
    is both lossless and non-fatal.
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        for token in collector.notifications:
            if any(token.startswith(p) for p in prefixes):
                return token
        await asyncio.sleep(0.1)
    return None


async def _raise_softap(client, collector):
    """Write START_AP until the device actually brings the AP up. Returns the IP.

    Retried rather than asserted once: the firmware serialises radio work, so
    queueWifiOp refuses START_AP while the boot scan it queued at startup
    (provisioning_strategy=scan_first) is still in flight, answering WIFI_FAILED
    with no retry of its own. That is the same race wifi-ap-establish.yaml waits
    out by gating on the scan spinner.
    """
    for _ in range(4):
        await client.write_gatt_char(CHAR_COMMAND, b"START_AP", response=True)
        token = await _await_token(collector, ("WIFI_READY:", "WIFI_FAILED"), 45.0)
        if token is not None and token.startswith("WIFI_READY:"):
            return token.split(":", 1)[1]
        await asyncio.sleep(5.0)  # let the in-flight radio op drain
    pytest.fail(
        f"START_AP never produced WIFI_READY in 4 attempts; "
        f"saw {collector.notifications!r}"
    )


async def _query_transport(client, collector):
    """Write STATUS until a TRANSPORT: notification actually arrives.

    Retried because a single Status notify is genuinely unreliable *while the
    SoftAP is up*: startSoftAP() biases the RF arbiter to Wi-Fi
    (ESP_COEX_PREFER_WIFI), starving the BLE slice. Observed on hardware — the
    device logged `STATUS query → TRANSPORT:wifi_ap` and `BLE notify:
    TRANSPORT:wifi_ap` while the central received nothing, and LINK_READY on the
    reconnect took 6.6 s instead of the usual sub-second.

    Same fragility the firmware already works around for scan results, where
    finishScanNotify() sends NETWORKS cfg::BLE_NETWORKS_NOTIFY_ATTEMPTS times for
    exactly this reason. STATUS is non-mutating, so asking repeatedly is free.
    """
    for _ in range(4):
        await client.write_gatt_char(CHAR_COMMAND, b"STATUS", response=True)
        token = await _await_token(collector, ("TRANSPORT:",), 6.0)
        if token is not None:
            return token
    pytest.fail(
        f"No TRANSPORT: notification after 4 STATUS queries; "
        f"saw {collector.notifications!r}"
    )


@pytest.mark.asyncio
async def test_softap_survives_ble_disconnect(real_ble_device, status_collector):
    """Raise the AP over BLE, drop the link, and prove the AP is still up."""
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
            await _await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "No LINK_READY on the first connect"

        ip = await _raise_softap(client, status_collector)
        assert ip.startswith("192.168.4."), f"Unexpected SoftAP IP: {ip!r}"

    # The link is gone. Under the old behaviour this is exactly where the device
    # ran tearDownWifiAfterBleDisconnect() and destroyed the AP.
    await asyncio.wait_for(disconnect_seen.wait(), timeout=10.0)

    # Advertising must resume — losing the central does not retire the radio.
    device = await BleakScanner.find_device_by_name(
        DEVICE_NAME, timeout=DEFAULT_SCAN_TIMEOUT
    )
    assert device is not None, "Device not rediscoverable after disconnect"

    # Reconnect and ask what transport it is on. STATUS is non-mutating, so a
    # wifi_ap answer can only mean the AP survived the disconnect.
    status_collector.reset()
    async with BleakClient(device) as client2:
        assert client2.is_connected
        await client2.start_notify(CHAR_STATUS, status_collector)
        # 15 s, not the usual 5: with the SoftAP up and coex biased to Wi-Fi,
        # LINK_READY on a reconnect was measured at 6.6 s.
        assert (
            await _await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "No LINK_READY on the reconnect"

        transport = await _query_transport(client2, status_collector)

    assert transport == "TRANSPORT:wifi_ap", (
        f"SoftAP did not survive the BLE disconnect — device reports {transport!r}. "
        "Expected 'TRANSPORT:wifi_ap' (cfg::SOFTAP_IDLE_TIMEOUT_MS owns the AP now, "
        "not the BLE link)."
    )
