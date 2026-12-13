"""Real PoC witnesses for the battery contract; requires an attached battery.

These tests never fake ADC/charger values. Wi-Fi uses the existing private bench
credentials fixture. LED timing, unplugging and calibrated voltage remain
separate operator/measurement observations.
"""

import asyncio
import json
import time
import urllib.error
import urllib.request

import pytest

from bleak_conftest import (
    BleakClient,
    CHAR_COMMAND,
    CHAR_STATUS,
    PAYLOAD_LINK_READY,
    await_token,
    join_home_network,
)

pytestmark = pytest.mark.bleak

_STATES = {"C": "charging", "N": "not_charging", "F": "full_estimated",
           "U": "unknown", "X": "unsupported"}


def _validate_snapshot(value):
    assert set(value) == {"supported", "voltage_mv", "level_pct", "charge_state"}
    assert type(value["supported"]) is bool
    state = value["charge_state"]
    assert state in _STATES.values()
    assert value["supported"] == (state != "unsupported")
    if state == "unsupported" or (state == "unknown" and value["voltage_mv"] is None):
        assert value["voltage_mv"] is None and value["level_pct"] is None
    else:
        assert type(value["voltage_mv"]) is int and 2500 <= value["voltage_mv"] <= 4500
        assert type(value["level_pct"]) is int and 0 <= value["level_pct"] <= 100
    return value


def _from_token(token):
    assert len(token.encode("utf-8")) <= 20
    assert token.startswith("BATTERY:")
    mv, pct, code = token.removeprefix("BATTERY:").split(",")
    assert code in _STATES
    if code == "X":
        assert (mv, pct) == ("-1", "-1")
    if "-1" in (mv, pct):
        assert code in ("U", "X") and (mv, pct) == ("-1", "-1")
    return _validate_snapshot({
        "supported": code != "X",
        "voltage_mv": None if mv == "-1" else int(mv),
        "level_pct": None if pct == "-1" else int(pct),
        "charge_state": _STATES[code],
    })


async def _live_sample(client, collector):
    deadline = asyncio.get_running_loop().time() + 12
    while asyncio.get_running_loop().time() < deadline:
        await client.write_gatt_char(CHAR_COMMAND, b"GET_BATTERY", response=True)
        token = await await_token(collector, ("BATTERY:",), 3)
        assert token is not None, "No reply to GET_BATTERY"
        value = _from_token(token)
        assert value["supported"], "Battery witness requires the PoC firmware"
        if value["voltage_mv"] is not None:
            return value
        await asyncio.sleep(1)
    pytest.fail("Attached PoC battery did not produce a valid numerical reading")


def _http_snapshot(ip):
    with urllib.request.urlopen(f"http://{ip}/battery", timeout=6) as response:
        assert response.status == 200
        return _validate_snapshot(json.load(response))


def _sse_snapshot(ip):
    request = urllib.request.Request(
        f"http://{ip}/events", headers={"Accept": "text/event-stream"}
    )
    with urllib.request.urlopen(request, timeout=12) as response:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            line = response.readline()
            assert line, "SSE closed before a battery event"
            if line.startswith(b"data:"):
                event = json.loads(line[5:])
                token = event.get("token", "")
                if token.startswith("BATTERY:"):
                    return _from_token(token)
    pytest.fail("No canonical BATTERY token on the real Wi-Fi SSE stream")


@pytest.mark.asyncio
async def test_battery_capability_ble(real_ble_device, status_collector):
    async with BleakClient(real_ble_device) as client:
        await client.start_notify(CHAR_STATUS, status_collector)
        assert await await_token(status_collector, (PAYLOAD_LINK_READY,), 15)
        value = await _live_sample(client, status_collector)
        await client.write_gatt_char(CHAR_COMMAND, b"STATUS", response=True)
        assert await await_token(status_collector, ("TRANSPORT:ble",), 5)
        await client.write_gatt_char(CHAR_COMMAND, b"GET_CAM", response=True)
        assert await await_token(status_collector, ("CAM:",), 5)
        assert not any(t.startswith("PHOTO:") for t in status_collector.notifications)
        status_collector.reset()
        heartbeat = await await_token(status_collector, ("BATTERY:",), 12)
        assert heartbeat, "No autonomous battery refresh within 12 seconds"
        _from_token(heartbeat)
        assert not any(t.startswith("PHOTO:") for t in status_collector.notifications)
        print("REAL_BATTERY_BLE=" + json.dumps(value, sort_keys=True))


@pytest.mark.asyncio
async def test_battery_capability_wifi(
    real_ble_device, status_collector, home_network_credentials
):
    async with BleakClient(real_ble_device) as client:
        await client.start_notify(CHAR_STATUS, status_collector)
        assert await await_token(status_collector, (PAYLOAD_LINK_READY,), 15)
        await _live_sample(client, status_collector)
        ip = await join_home_network(client, status_collector, *home_network_credentials)
        deadline = asyncio.get_running_loop().time() + 30
        while client.is_connected and asyncio.get_running_loop().time() < deadline:
            await asyncio.sleep(0.2)
        assert not client.is_connected, "BLE must stop after Wi-Fi becomes active"

    value = None
    for attempt in range(6):
        try:
            value = await asyncio.to_thread(_http_snapshot, ip)
            break
        except (urllib.error.URLError, OSError):
            if attempt == 5:
                raise
            await asyncio.sleep(1)
    assert value["supported"] and value["voltage_mv"] is not None
    print("REAL_BATTERY_HTTP=" + json.dumps({"ip": ip, "snapshot": value}, sort_keys=True))
    event = await asyncio.to_thread(_sse_snapshot, ip)
    assert event["supported"] and event["voltage_mv"] is not None
    print("REAL_BATTERY_WIFI=" + json.dumps({"ip": ip, "http": value, "sse": event},
                                          sort_keys=True))
