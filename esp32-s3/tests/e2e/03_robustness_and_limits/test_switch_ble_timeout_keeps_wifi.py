"""
E2E witness — a timed-out SWITCH:ble leaves the device exactly where it
started, because the Wi-Fi link is never dropped (Amendment 7, coexistence
window): BLE is raised BESIDE the live STA, advertises for the bounded
LINK_READY wait (≤ 30 s), and goes away again when nobody subscribes.

Drive: join the household network (fresh CONNECT: — nothing is stored), then
`POST /bluetooth` and connect NO central. Throughout the window `GET /status`
must keep answering `wifi_sta` (the phone keeps its transport while the new
one comes up), the device must be discoverable over BLE during the window,
and after the timeout it must no longer advertise while `/status` still
answers — same IP lease, no reboot.

This is ALSO the regression guard for the coex abort seen on the bench
(2026-08-22): the old revert ladder restarted Wi-Fi beside an advertising
NimBLE with the driver still at PS_NONE → wifi_hw_start →
coex_core_disable → abort() → reboot. Under coexistence Wi-Fi is never
restarted; and the window itself only opens after the driver is put back at
MIN_MODEM (wifiManager::enableModemSleepForBle). A reboot shows up here as a
gap in `/status` or a freshly booted device answering the scan after the
window.

Only the STA origin is host-drivable here (see test_startap_tears_ble.py for
why the host cannot join the device AP); the SoftAP origin is exercised by
the Android wifi-ap journey's return leg (`tests.sh`).

Bench requirements: same as test_sta_join_capture.py (real board, .env
NETWORK_ID/NETWORK_PASS, host on that LAN). Skips cleanly otherwise.
Tagged `bleak`. ~75 s wall-clock (the 30 s LINK_READY wait dominates).
"""

import asyncio
import json
import urllib.error
import urllib.request

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_STATUS,
    PAYLOAD_LINK_READY,
    _bleak_available,
    _scan_for_device,
    await_token,
    join_home_network,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

_HTTP_TIMEOUT_S = 6.0
_BLE_TEARDOWN_TIMEOUT_S = 30.0
# BLE_SWITCH_WAIT_LINK_READY_MS — the coexistence window.
_SWITCH_WINDOW_S = 30.0
# /status is sampled this often through the window; a miss is tolerated only
# while an advertising start / conn-param shuffle could plausibly cost one
# round-trip, never two in a row.
_STATUS_POLL_DELAY_S = 3.0
_REVERT_POLL_DELAY_S = 3.0
# After the window closes: BLE deinit + power-save restore, then the device
# must be OFF the air.
_POST_WINDOW_SETTLE_S = 8.0


def _get_status(ip: str):
    req = urllib.request.Request(f"http://{ip}/status", method="GET")
    with urllib.request.urlopen(req, timeout=_HTTP_TIMEOUT_S) as resp:
        return resp.status, json.loads(resp.read())


@pytest.mark.asyncio
async def test_switch_ble_timeout_keeps_sta(
    real_ble_device, status_collector, home_network_credentials
):
    """STA → SWITCH:ble with no central → STA never dropped, BLE comes and goes."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    ssid, password = home_network_credentials

    # Establish the origin: fresh CONNECT: (no stored credentials to lean on),
    # then wait out the exclusivity teardown of the BLE link.
    async with BleakClient(real_ble_device) as client:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "No LINK_READY on connect"
        ip = await join_home_network(client, status_collector, ssid, password)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + _BLE_TEARDOWN_TIMEOUT_S
        while client.is_connected and loop.time() < deadline:
            await asyncio.sleep(0.5)
        assert not client.is_connected, "BLE not torn down after STA join"

    # Wait for the STA surface, then ask for BLE and abandon the device there.
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 30.0
    while loop.time() < deadline:
        try:
            status, doc = await asyncio.to_thread(_get_status, ip)
            if status == 200 and doc.get("current_transport") == "wifi_sta":
                break
        except (urllib.error.URLError, OSError):
            pass
        await asyncio.sleep(_REVERT_POLL_DELAY_S)
    else:
        pytest.fail(f"STA surface at {ip} never answered before the switch")

    # Bodiless by contract — the browser app relies on this being a
    # CORS-simple request (no preflight), so send exactly what it sends.
    req = urllib.request.Request(f"http://{ip}/bluetooth", method="POST")
    try:
        with urllib.request.urlopen(req, timeout=_HTTP_TIMEOUT_S) as resp:
            assert resp.status == 200
    except (urllib.error.URLError, OSError):
        pass  # accepted switch may sever the socket mid-response — expected

    # NO central connects. Through the whole window the STA must keep
    # answering — that is the coexistence contract — and the device must be
    # advertising beside it (scanned concurrently, in a worker thread, so the
    # /status sampling is not starved by the scan).
    scan = asyncio.create_task(asyncio.to_thread(_scan_for_device))
    deadline = loop.time() + _SWITCH_WINDOW_S
    misses = 0
    samples = 0
    while loop.time() < deadline:
        try:
            status, doc = await asyncio.to_thread(_get_status, ip)
            assert status == 200 and doc.get("current_transport") == "wifi_sta", (
                f"/status answered {doc!r} mid-switch — the STA must stay the "
                "active transport until a central subscribes"
            )
            misses = 0
            samples += 1
        except (urllib.error.URLError, OSError):
            misses += 1
            assert misses < 2, (
                f"/status stopped answering at {ip} during the switch window — "
                "Wi-Fi was dropped before any central subscribed (or the device "
                "rebooted)."
            )
        await asyncio.sleep(_STATUS_POLL_DELAY_S)
    assert samples >= 5, f"only {samples} /status samples over the window"
    assert await scan is not None, (
        "Device was not discoverable over BLE during the switch window — "
        "BLE never came up beside the kept STA."
    )

    # Window closed: BLE must be gone again, the STA untouched.
    await asyncio.sleep(_POST_WINDOW_SETTLE_S)
    device = await asyncio.to_thread(_scan_for_device)
    assert device is None, (
        "Device still advertising after the switch window closed — BLE was "
        "not dropped on the LINK_READY timeout."
    )

    # And the link it never left is still there, same lease, same network.
    status, doc = await asyncio.to_thread(_get_status, ip)
    assert status == 200 and doc.get("current_transport") == "wifi_sta"
    assert doc.get("ssid") == ssid, (
        f"On {doc.get('ssid')!r} after the window, expected {ssid!r}."
    )
