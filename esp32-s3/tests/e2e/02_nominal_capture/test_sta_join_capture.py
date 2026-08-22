"""
E2E witness — join a REAL external network (STA) and capture over it.

The device stores no credentials, so this is a full fresh provisioning every
run: BLE `CONNECT:<NETWORK_ID>:<NETWORK_PASS>` (credentials from the repo-root
`.env`), the exclusivity teardown of BLE, then HTTP on the household LAN —
`GET /status` reporting `wifi_sta`, `POST /capture` returning a photo id, and
the two transitions HTTP alone can drive from STA: back to BLE via
`POST /bluetooth` and to sleep via `POST /sleep`.

Closes three hardware edges of the connection-mode matrix at once:
BLE → wifi-join (with image capture over it), wifi-join → BLE, and
wifi-join → sleep.

Bench requirements: real ESP32-S3 on USB, `NETWORK_ID` / `NETWORK_PASS` in the
repo-root `.env`, and the HOST on that same LAN (the HTTP phase routes over
it). Skips cleanly when any of that is missing. Tagged `bleak`.

Coex rule honored by construction: every HTTP phase runs only after the BLE
link is gone (the exclusivity invariant tears it down on Wi-Fi bring-up), so
nothing here ever gates on HTTP while a GATT session is live.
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

# The device answers on the LAN a beat after WIFI_READY (ARP + route settle,
# plus the notify-flush/NimBLE-deinit window on the device side).
_HTTP_SETTLE_ATTEMPTS = 8
_HTTP_SETTLE_DELAY_S = 3.0
_HTTP_TIMEOUT_S = 6.0
# BLE teardown after a successful bring-up (flush window + NimBLE deinit).
_BLE_TEARDOWN_TIMEOUT_S = 30.0
# POST /bluetooth → advertising → scan window for the reconnect.
_BLE_RETURN_SCAN_ATTEMPTS = 6


def _http_json(method: str, url: str, timeout: float = _HTTP_TIMEOUT_S):
    """One stdlib HTTP round-trip → (status_code, parsed_json_or_None)."""
    req = urllib.request.Request(url, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = resp.read()
        try:
            return resp.status, json.loads(body)
        except (ValueError, UnicodeDecodeError):
            return resp.status, None


async def _await_http_status(ip: str):
    """Retry GET /status until the STA surface answers; returns the JSON."""
    last_error = None
    for _ in range(_HTTP_SETTLE_ATTEMPTS):
        try:
            status, doc = await asyncio.to_thread(
                _http_json, "GET", f"http://{ip}/status"
            )
            if status == 200 and doc is not None:
                return doc
        except (urllib.error.URLError, OSError) as exc:
            last_error = exc
        await asyncio.sleep(_HTTP_SETTLE_DELAY_S)
    pytest.fail(
        f"GET http://{ip}/status never answered after "
        f"{_HTTP_SETTLE_ATTEMPTS} attempts (last error: {last_error!r})"
    )


async def _join_and_release_ble(real_ble_device, status_collector, creds) -> str:
    """BLE pair → CONNECT: the household network → wait out the BLE teardown.

    Returns the device's STA IP. The client disconnect is DEVICE-initiated
    (exclusivity invariant) — observing it here is part of the contract.
    """
    ssid, password = creds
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
        assert not client.is_connected, (
            "BLE central still connected after a successful STA join — the "
            "inactive radio must be fully torn down (exclusivity invariant)."
        )
    return ip


@pytest.mark.asyncio
async def test_sta_join_then_http_capture(
    real_ble_device, status_collector, home_network_credentials
):
    """CONNECT: real router → TRANSPORT wifi_sta over HTTP → POST /capture id."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    ip = await _join_and_release_ble(
        real_ble_device, status_collector, home_network_credentials
    )

    doc = await _await_http_status(ip)
    assert doc.get("current_transport") == "wifi_sta", (
        f"/status reports {doc!r} — expected current_transport wifi_sta after "
        "a fresh CONNECT: provisioning."
    )
    assert doc.get("mode") == "STA"

    status, capture = await asyncio.to_thread(
        _http_json, "POST", f"http://{ip}/capture", 30.0
    )
    assert status == 200 and capture is not None and "id" in capture, (
        f"POST /capture over the joined network did not return a photo id "
        f"(status={status}, body={capture!r})"
    )

    # The stored artifact is fetchable over the same link — capture over STA
    # is only proven when the bytes come back.
    photo_url = f"http://{ip}/photos/{capture['id']}"
    req = urllib.request.Request(photo_url, method="GET")
    with urllib.request.urlopen(req, timeout=30.0) as resp:
        first = resp.read(3)
        assert resp.status == 200 and first == b"\xff\xd8\xff", (
            f"GET {photo_url} did not stream a JPEG (status={resp.status}, "
            f"first bytes={first!r})"
        )


@pytest.mark.asyncio
async def test_sta_bluetooth_preflight_answered(
    real_ble_device, status_collector, home_network_credentials
):
    """The browser app's CORS story on the STA surface.

    `POST /bluetooth` is bodiless so Chromium never preflights it; but any
    route the web app calls with a JSON body gets an `OPTIONS` first, and the
    firmware used to answer that 404 (`onNotFound`) — which is how the old
    `/transport` switch silently never left the browser. Pin both halves:
    a browser-shaped preflight is answered 2xx with the CORS headers, and the
    plain bodiless POST is what actually moves the device.
    """
    if not _bleak_available():
        pytest.skip("bleak not installed")

    ip = await _join_and_release_ble(
        real_ble_device, status_collector, home_network_credentials
    )
    await _await_http_status(ip)

    preflight = urllib.request.Request(
        f"http://{ip}/bluetooth",
        method="OPTIONS",
        headers={
            "Origin": "http://localhost:8081",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    with urllib.request.urlopen(preflight, timeout=_HTTP_TIMEOUT_S) as resp:
        assert resp.status in (200, 204), (
            f"OPTIONS /bluetooth answered {resp.status}; a browser treats a "
            "non-2xx preflight as a refused request"
        )
        assert resp.headers.get("Access-Control-Allow-Origin") == "*"
        assert resp.headers.get("Access-Control-Allow-Headers"), (
            "preflight answer carries no Access-Control-Allow-Headers"
        )

    # The preflight must not have touched the transport state machine.
    status, doc = await asyncio.to_thread(_http_json, "GET", f"http://{ip}/status")
    assert status == 200 and doc.get("current_transport") == "wifi_sta"

    # Now the real thing: bodiless POST, and the device re-advertises.
    req = urllib.request.Request(f"http://{ip}/bluetooth", method="POST")
    try:
        with urllib.request.urlopen(req, timeout=_HTTP_TIMEOUT_S) as resp:
            assert resp.status == 200
            assert json.loads(resp.read()) == {"transport": "ble", "state": "switching"}
    except (urllib.error.URLError, OSError):
        pass  # accepted switch may sever the socket mid-response — expected

    device = None
    for _ in range(_BLE_RETURN_SCAN_ATTEMPTS):
        device = await asyncio.to_thread(_scan_for_device)
        if device is not None:
            break
        await asyncio.sleep(2.0)
    assert device is not None, "Device never re-advertised after POST /bluetooth"
    async with BleakClient(device) as client:
        assert client.is_connected


@pytest.mark.asyncio
async def test_sta_to_ble_switch(
    real_ble_device, status_collector, home_network_credentials
):
    """wifi-join → BLE: POST /bluetooth advertises BESIDE the STA; a central completes it.

    Coexistence window (Amendment 7): after the 200 the STA keeps answering
    `/status` while the device advertises; the app's subscribe on the new
    link (LINK_READY) is what flips the transport — `TRANSPORT:ble` arrives
    over BLE first, and only then does the HTTP surface go away.
    """
    if not _bleak_available():
        pytest.skip("bleak not installed")

    ip = await _join_and_release_ble(
        real_ble_device, status_collector, home_network_credentials
    )
    await _await_http_status(ip)

    # Bodiless by contract — the browser app relies on this being a
    # CORS-simple request (no preflight), so send exactly what it sends.
    req = urllib.request.Request(f"http://{ip}/bluetooth", method="POST")
    with urllib.request.urlopen(req, timeout=_HTTP_TIMEOUT_S) as resp:
        assert resp.status == 200
        assert json.loads(resp.read()) == {"transport": "ble", "state": "switching"}

    # Wi-Fi is KEPT while BLE comes up: the STA still answers.
    await asyncio.sleep(1.0)
    status, doc = await asyncio.to_thread(_http_json, "GET", f"http://{ip}/status")
    assert status == 200 and doc.get("current_transport") == "wifi_sta", (
        f"/status answered {doc!r} right after POST /bluetooth — the STA must "
        "stay up until a central subscribes"
    )

    # The device is advertising beside it; connect a central and prove
    # LINK_READY then TRANSPORT:ble — the confirmation the app waits for.
    device = None
    for _ in range(_BLE_RETURN_SCAN_ATTEMPTS):
        device = await asyncio.to_thread(_scan_for_device)
        if device is not None:
            break
        await asyncio.sleep(2.0)
    assert device is not None, (
        "Device never advertised beside the STA after POST /bluetooth."
    )

    status_collector.reset()
    async with BleakClient(device) as client:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "No LINK_READY after switching back from STA to BLE"
        assert (
            await await_token(status_collector, ("TRANSPORT:ble",), 15.0)
            is not None
        ), "No TRANSPORT:ble confirmation over the new link"

        # Now, and only now, the old transport goes away.
        loop = asyncio.get_running_loop()
        deadline = loop.time() + 10.0
        http_gone = False
        while loop.time() < deadline:
            try:
                await asyncio.to_thread(_http_json, "GET", f"http://{ip}/status")
            except (urllib.error.URLError, OSError):
                http_gone = True
                break
            await asyncio.sleep(1.0)
        assert http_gone, "STA surface still answering after TRANSPORT:ble"
        assert client.is_connected, "BLE link dropped while Wi-Fi was torn down"


@pytest.mark.asyncio
async def test_sta_to_sleep(
    real_ble_device, status_collector, home_network_credentials
):
    """wifi-join → sleep: POST /sleep answers 200, then the surface goes dark."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    ip = await _join_and_release_ble(
        real_ble_device, status_collector, home_network_credentials
    )
    await _await_http_status(ip)

    status, body = await asyncio.to_thread(
        _http_json, "POST", f"http://{ip}/sleep"
    )
    assert status == 200 and body == {"status": "sleeping"}, (
        f"POST /sleep from STA did not accept (status={status}, body={body!r})"
    )

    # Deep sleep kills the LAN surface. Give the flush window a beat, then
    # every probe must fail — an answering /status here would mean the device
    # ignored its own 200.
    await asyncio.sleep(8.0)
    with pytest.raises((urllib.error.URLError, OSError)):
        _http_json("GET", f"http://{ip}/status", timeout=4.0)
