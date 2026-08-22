"""
E2E witness — a station that drops off the SoftAP can re-join promptly.

Stability regression this pins: with `SOFTAP_MAX_CLIENTS = 1` and no AP-side
inactivity timer, a client that left without deauthing sat in the driver's
station table for the IDF default of 300 s — blocking the ONLY client slot
(the phone's re-join surfaced as `unavailable`, indistinguishable from "AP is
not there") while the "station is presence" idle deferral kept the dead AP up
indefinitely. The fix (`esp_wifi_set_inactive_time(WIFI_IF_AP,
SOFTAP_STA_INACTIVE_TIMEOUT_S)` in startSoftAP, plus split station events)
frees the slot within 60 s; a CLEAN disconnect (what nmcli does) frees it
immediately, which is what this test can assert without waiting a minute.

Unlike every other bleak test, this one needs the HOST to join the AP — which
is exactly what the rest of the suite must never do (it would lock the phone
out). It is therefore opt-in twice over: the `bleak` tag AND the
SOFTAP_HOST_IFACE env var naming a dedicated Wi-Fi interface (e.g.
`SOFTAP_HOST_IFACE=wlan1`), managed by NetworkManager (nmcli). Never point it
at the interface carrying your bench's own connectivity.

Requires a real ESP32-S3. Journey: BLE pair -> START_AP -> host joins ->
/health over the AP -> clean disconnect -> re-join -> /health again. The
second join+health is the witness: a ghost-station slot block would fail it.
"""

import asyncio
import json
import os
import shutil
import subprocess
import urllib.request

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_STATUS,
    PAYLOAD_LINK_READY,
    _bleak_available,
    await_token,
    raise_softap,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

_AP_SSID = "baby"
_AP_PASSWORD = "babypassword"
# One nmcli join can take a while against a just-raised AP (scan + WPA2 +
# DHCP against the ESP32's DHCP server).
_JOIN_TIMEOUT_S = 45
_HEALTH_ATTEMPTS = 8
_HEALTH_RETRY_GAP_S = 3.0


def _host_iface() -> str | None:
    iface = os.environ.get("SOFTAP_HOST_IFACE", "").strip()
    if not iface or shutil.which("nmcli") is None:
        return None
    return iface


def _nmcli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["nmcli", *args], capture_output=True, text=True, timeout=_JOIN_TIMEOUT_S
    )


def _join_softap(iface: str) -> None:
    # `nmcli dev wifi connect` scans, associates, and waits for DHCP itself.
    result = _nmcli(
        "dev", "wifi", "connect", _AP_SSID, "password", _AP_PASSWORD, "ifname", iface
    )
    assert result.returncode == 0, (
        f"nmcli could not join '{_AP_SSID}' on {iface}: "
        f"{result.stdout.strip()} {result.stderr.strip()}"
    )


def _leave_softap(iface: str) -> None:
    # A clean disconnect deauths — the AP frees the station slot immediately.
    # (The 60 s inactivity timer covers the unclean case this test cannot
    # simulate without yanking an antenna.)
    _nmcli("dev", "disconnect", iface)
    # Stop NetworkManager from immediately re-joining the AP behind our back.
    _nmcli("connection", "delete", _AP_SSID)


async def _fetch_health(ip: str) -> bool:
    def attempt() -> bool:
        try:
            with urllib.request.urlopen(f"http://{ip}/health", timeout=5) as response:
                return json.load(response).get("status") == "ok"
        except OSError:
            return False

    for _ in range(_HEALTH_ATTEMPTS):
        if await asyncio.get_running_loop().run_in_executor(None, attempt):
            return True
        await asyncio.sleep(_HEALTH_RETRY_GAP_S)
    return False


@pytest.mark.asyncio
async def test_softap_station_drop_rejoin(real_ble_device, status_collector):
    """Join, drop cleanly, re-join: the single client slot must free up."""
    if not _bleak_available():
        pytest.skip("bleak not installed")
    iface = _host_iface()
    if iface is None:
        pytest.skip(
            "SOFTAP_HOST_IFACE not set (or nmcli missing) — this test joins the "
            "AP from the host and needs a dedicated Wi-Fi interface"
        )

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "No LINK_READY on connect"
        ip = await raise_softap(client, status_collector)
        assert ip.startswith("192.168.4."), f"Unexpected SoftAP IP: {ip!r}"

    # BLE is torn down by the exclusivity invariant; from here the AP is the
    # only surface. Join -> prove -> leave -> re-join -> prove.
    try:
        _join_softap(iface)
        assert await _fetch_health(ip), (
            "first join: GET /health never answered ok over the AP"
        )

        _leave_softap(iface)
        # Give the AP a beat to process the deauth before the re-join's scan.
        await asyncio.sleep(3.0)

        _join_softap(iface)
        assert await _fetch_health(ip), (
            "re-join: GET /health never answered ok — the AP most likely still "
            "held the previous association in its single client slot "
            "(SOFTAP_MAX_CLIENTS=1 + missing station inactivity timer)"
        )
    finally:
        _leave_softap(iface)
