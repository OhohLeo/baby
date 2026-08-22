"""
E2E witness — a timed-out SWITCH:ble returns the device to the mode it
started from, in the link itself (feature.md: "A failed mode change returns
the device to the mode it started in — not just in what the app says").

Drive: join the household network (fresh CONNECT: — nothing is stored), then
`POST /transport {"transport":"ble"}` and connect NO central. After the
bounded LINK_READY wait (≤ 30 s) the firmware's revert ladder rejoins the
origin STA from its RAM-only session snapshot — observable from the host as
the device answering `GET /status` with `wifi_sta` on the LAN again.

Only the STA origin is host-drivable here: a SoftAP origin would need the
switch request to arrive over HTTP-on-the-AP, and the host cannot join the
device AP (SOFTAP_MAX_CLIENTS=1 — the phone's slot; see
test_startap_tears_ble.py). The SoftAP-origin revert is exercised by the
Android wifi-ap journey's fallback phase (`tests.sh`, WIFI_AP_FALLBACK) and
by the serial witness patterns there.

Bench requirements: same as test_sta_join_capture.py (real board, .env
NETWORK_ID/NETWORK_PASS, host on that LAN). Skips cleanly otherwise.
Tagged `bleak`. ~90 s wall-clock (the 30 s LINK_READY wait dominates).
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
    await_token,
    join_home_network,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

_HTTP_TIMEOUT_S = 6.0
_BLE_TEARDOWN_TIMEOUT_S = 30.0
# BLE_SWITCH_WAIT_LINK_READY_MS (30 s) + the rejoin's association/DHCP window
# + LAN settle. Polled, so a fast revert returns early.
_REVERT_BUDGET_S = 90.0
_REVERT_POLL_DELAY_S = 3.0


def _get_status(ip: str):
    req = urllib.request.Request(f"http://{ip}/status", method="GET")
    with urllib.request.urlopen(req, timeout=_HTTP_TIMEOUT_S) as resp:
        return resp.status, json.loads(resp.read())


@pytest.mark.asyncio
async def test_switch_ble_timeout_reverts_to_sta_origin(
    real_ble_device, status_collector, home_network_credentials
):
    """STA → SWITCH:ble with no central → device rejoins the STA it left."""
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

    req = urllib.request.Request(
        f"http://{ip}/transport",
        data=json.dumps({"transport": "ble"}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=_HTTP_TIMEOUT_S) as resp:
            assert resp.status == 200
    except (urllib.error.URLError, OSError):
        pass  # accepted switch may sever the socket mid-response — expected

    # NO central connects. The bounded wait expires and the revert ladder must
    # put the STA link back — same IP lease, /status answering wifi_sta again.
    deadline = loop.time() + _REVERT_BUDGET_S
    reverted = None
    while loop.time() < deadline:
        await asyncio.sleep(_REVERT_POLL_DELAY_S)
        try:
            status, doc = await asyncio.to_thread(_get_status, ip)
        except (urllib.error.URLError, OSError):
            continue  # still mid-switch / mid-rejoin
        if status == 200 and doc.get("current_transport") == "wifi_sta":
            reverted = doc
            break
    assert reverted is not None, (
        f"Device never came back on its STA link at {ip} within "
        f"{_REVERT_BUDGET_S}s of an unanswered SWITCH:ble — the failed switch "
        "must revert to the origin mode in the link itself."
    )
    assert reverted.get("ssid") == ssid, (
        f"Reverted to {reverted.get('ssid')!r}, expected the origin network "
        f"{ssid!r}."
    )
