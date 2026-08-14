"""
E2E witness — SWITCH:wifi is refused outright (no-connection-memory).

Wire contract (gatt-profile.yaml Command block): `SWITCH:wifi` meant "rejoin
the stored network", and the device stores no credentials — nothing about a
connection survives a power cycle. The refusal is IMMEDIATE and unconditional:
`SWITCH_FAILED:wifi` with NO preceding `SWITCHING:` ack and no state change
(same shape as the unknown-<kind> branch). Joining a network is always a fresh
`CONNECT:<ssid>:<password>` after a `SCAN_WIFI`.

This replaces the old state-conditional test: there is no provisioned branch
any more, because there is no credential state for the bench to be in.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`. A few seconds wall-clock
(the refusal involves no radio work at all).
"""

import pytest

pytestmark = pytest.mark.bleak

from bleak_conftest import (
    CHAR_COMMAND,
    CHAR_STATUS,
    PAYLOAD_LINK_READY,
    PAYLOAD_SWITCH_FAILED,
    PAYLOAD_SWITCHING,
    _bleak_available,
    await_token,
    query_transport,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

# The refusal is synchronous in the command handler — the only latency is the
# notify round-trip.
_REFUSAL_TIMEOUT_S = 15.0


@pytest.mark.asyncio
async def test_switch_wifi_refused_outright(real_ble_device, status_collector):
    """SWITCH:wifi → SWITCH_FAILED:wifi, no SWITCHING ack, transport unchanged."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "No LINK_READY on connect"

        await client.write_gatt_char(CHAR_COMMAND, b"SWITCH:wifi", response=True)

        verdict = await await_token(
            status_collector, (PAYLOAD_SWITCH_FAILED,), _REFUSAL_TIMEOUT_S
        )
        assert verdict == "SWITCH_FAILED:wifi", (
            f"No SWITCH_FAILED:wifi within {_REFUSAL_TIMEOUT_S}s; saw "
            f"{status_collector.notifications!r}"
        )
        # The refusal must not have been dressed up as an accepted switch: a
        # SWITCHING: ack followed by a failure is the OLD (attempt-then-fail)
        # contract, and the app renders it as an in-flight switch.
        assert not any(
            n.startswith(PAYLOAD_SWITCHING) for n in status_collector.notifications
        ), (
            f"SWITCHING: emitted before the refusal; saw "
            f"{status_collector.notifications!r}"
        )

        # No state change: the device re-reports a non-wifi transport — the BLE
        # link this query travels over is itself proof BLE was never torn down.
        status_collector.reset()
        transport = await query_transport(client, status_collector)
        assert not transport.startswith("TRANSPORT:wifi"), (
            f"Device reports {transport!r} after a refused switch — the refusal "
            "must leave the active transport untouched."
        )
