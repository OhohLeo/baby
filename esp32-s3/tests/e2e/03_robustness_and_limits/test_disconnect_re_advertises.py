"""
E2E witness — disconnect → re-advertise → reconnect → fresh LINK_READY.

Validates that on disconnect the device resumes advertising and the
LINK_READY state resets, so a reconnect emits a fresh LINK_READY.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`.
"""

import asyncio

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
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


@pytest.mark.asyncio
async def test_disconnect_re_advertises(real_ble_device, status_collector):
    """Disconnect, rediscover, reconnect, observe fresh LINK_READY."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    disconnect_seen = asyncio.Event()

    def on_disconnected(client):
        disconnect_seen.set()

    # Connect, subscribe, observe LINK_READY, then disconnect. No context
    # manager: on this bench the rapid connect→disconnect cycle can kill the
    # host's D-Bus reader mid-`disconnect()` (dbus_fast EOFError) — a HOST
    # stack hiccup, not device behavior. The witness's real assertions (the
    # device re-advertises and re-emits LINK_READY) follow below and stay
    # strict: if the link never actually dropped, rediscovery of a fresh
    # advertisement fails and so does the test.
    client = BleakClient(real_ble_device, disconnected_callback=on_disconnected)
    await client.connect()
    try:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        first = await status_collector.wait_for_next(timeout=10.0)
        assert first == PAYLOAD_LINK_READY
    finally:
        try:
            await client.disconnect()
        except (EOFError, Exception) as err:  # noqa: BLE001 — host-stack teardown only
            print(f"host-side disconnect raised {type(err).__name__}: {err} (tolerated)")

    # Wait for the disconnect callback; tolerate its loss when the D-Bus
    # reader died — the rediscovery assert below is the authoritative check.
    try:
        await asyncio.wait_for(disconnect_seen.wait(), timeout=10.0)
    except asyncio.TimeoutError:
        print("disconnected_callback never fired (tolerated — see rediscovery assert)")

    # Rediscover — the device must be advertising again.
    device = await BleakScanner.find_device_by_name(
        DEVICE_NAME, timeout=DEFAULT_SCAN_TIMEOUT
    )
    assert device is not None, "Device not rediscoverable after disconnect"

    # Reconnect and observe a fresh LINK_READY.
    status_collector.reset()
    async with BleakClient(device) as client2:
        assert client2.is_connected
        await client2.start_notify(CHAR_STATUS, status_collector)
        link_ready = await status_collector.wait_for_next(timeout=10.0)
        assert link_ready == PAYLOAD_LINK_READY, (
            f"Expected fresh '{PAYLOAD_LINK_READY}' on reconnect, got '{link_ready}'"
        )
