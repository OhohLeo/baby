"""
E2E witness — BLE advertising → connected → disconnected end-to-end chain.

esp32_spec.md §6 (`03_robustness_and_limits/test_advertising_to_connected_transition.py`).

The RGB status LED visual transitions (BleAdvertising blue blink →
BleConnected solid blue → back to BleAdvertising on disconnect) are wired
by `rgbLed::onBleConnected()` / `rgbLed::onBleDisconnected()`, which fire
from the NimBLE `ServerCallbacks::onConnect` / `onDisconnect` hooks in
`BleConnectivity.cpp`. Those hooks are already exercised at the UNIT-test
level by `tests/unit/test_ble_connectivity` (it drives the onConnect /
onDisconnect code paths that wire into the `rgbLed::*` setters). This
real-hardware E2E test therefore does NOT attempt to capture serial output
(no USB-serial tap is assumed on the test rig) — it only bakes the
end-to-end BLE chain: connect → LINK_READY → PING/PONG → disconnect →
re-advertise. The LED solid-blue / back-to-blinking transitions are
witnessed by the already-unit-tested hooks, not re-asserted from serial
here.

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
    PAYLOAD_PING,
    PAYLOAD_PONG,
    _bleak_available,
)

try:
    from bleak import BleakClient, BleakScanner
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]
    BleakScanner = None  # type: ignore[assignment]


@pytest.mark.asyncio
async def test_advertising_to_connected_disconnected_visuals(
    real_ble_device, status_collector
):
    """Connect → LINK_READY → PING/PONG → disconnect → re-advertise.

    Bakes the end-to-end BLE chain that drives the LED's onConnect /
    onDisconnect hooks. The LED visual itself is covered at the unit-test
    level (test_ble_connectivity); this witness only asserts the BLE flow
    looks sane.
    """
    if not _bleak_available():
        pytest.skip("bleak not installed")

    disconnect_seen = asyncio.Event()

    def on_disconnected(client):
        disconnect_seen.set()

    # 1. Connect (forces the onConnect hook → rgbLed::onBleConnected → solid
    #    blue). Subscribe to Status and observe the LINK_READY notice. No
    #    context manager: the connect→disconnect cycle can kill the host's
    #    D-Bus reader mid-`disconnect()` (dbus_fast EOFError) — host-stack
    #    only; the authoritative device-side assert is the rediscovery below.
    client = BleakClient(real_ble_device, disconnected_callback=on_disconnected)
    await client.connect()
    try:
        assert client.is_connected

        await client.start_notify(CHAR_STATUS, status_collector)
        try:
            first = await status_collector.wait_for_next(timeout=10.0)
            assert first == PAYLOAD_LINK_READY, (
                f"Expected '{PAYLOAD_LINK_READY}' on connect, got '{first}'"
            )

            # 2. Write PING to the Command characteristic and expect PONG back.
            #    This also fires rgbLed::flashCommand() once (the command-write
            #    yellow flash), but the visual is not captured here — see module
            #    docstring.
            await client.write_gatt_char(CHAR_COMMAND, PAYLOAD_PING)
            pong = await status_collector.wait_for_token((PAYLOAD_PONG,))
            assert pong == PAYLOAD_PONG, (
                f"Expected '{PAYLOAD_PONG}' after PING, got '{pong}'"
            )
        finally:
            try:
                await client.stop_notify(CHAR_STATUS)
            except Exception:
                pass  # already disconnected
    finally:
        try:
            await client.disconnect()
        except (EOFError, Exception) as err:  # noqa: BLE001 — host-stack teardown only
            print(f"host-side disconnect raised {type(err).__name__}: {err} (tolerated)")

    # 3. Wait for the disconnected callback (onDisconnect hook →
    #    rgbLed::onBleDisconnected → back to BleAdvertising blink); tolerate
    #    its loss when the D-Bus reader died — rediscovery below is strict.
    try:
        await asyncio.wait_for(disconnect_seen.wait(), timeout=10.0)
    except asyncio.TimeoutError:
        print("disconnected_callback never fired (tolerated — see rediscovery assert)")

    # 4. Re-discover: by default NimBLE re-advertises after disconnect, so
    #    the device must be findable again within the scan window. This bakes
    #    the back-to-advertising transition end-to-end. A short timeout is
    #    enough; if discovery is slow on this rig the test fails loudly
    #    rather than silently passing.
    redev = await BleakScanner.find_device_by_name(
        DEVICE_NAME, timeout=DEFAULT_SCAN_TIMEOUT
    )
    assert redev is not None, (
        f"Device '{DEVICE_NAME}' not rediscoverable after disconnect — "
        "NimBLE did not resume advertising"
    )
