"""
E2E witness — SWITCH:wifi without stored STA credentials fails loudly and
reverts (exclusive-energy-modes: a failed switch is surfaced, never silent).

Wire contract (gatt-profile.yaml Command block / feature.md AC #7): the device
acks an accepted switch with `SWITCHING:wifi`, then — with no NVS credentials
to rejoin — answers `SWITCH_FAILED:wifi` (the 503-parity failure) and stays on
its prior transport. A follow-up STATUS must re-report a non-wifi transport:
the device never half-switches.

PRECONDITION: a fresh/unprovisioned device (no stored STA credentials). This
is the normal state of the e2e bench device — provisioning it is a manual act.
If the device HAS credentials the switch legitimately succeeds (BLE tears
down, TRANSPORT:wifi_sta): that is the OTHER contract path, so the test skips
with an explicit reason instead of failing on a healthy device.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`. ~30 s wall-clock (the
failure includes the firmware's bounded STA association attempt).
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

# The failure path spans the firmware's bounded STA join attempt
# (WIFI_CONNECT_TIMEOUT_MS ladder) before SWITCH_FAILED:wifi is emitted.
_SWITCH_VERDICT_TIMEOUT_S = 90.0


@pytest.mark.asyncio
async def test_switch_wifi_no_creds_fails(real_ble_device, status_collector):
    """SWITCH:wifi with no stored creds → SWITCHING → SWITCH_FAILED → non-wifi."""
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

        # Accepted: the in-flight ack must come first (the app mirrors it into
        # its blinking `energySwitch` state — silence here would strand the UI).
        switching = await await_token(status_collector, (PAYLOAD_SWITCHING,), 15.0)
        assert switching == "SWITCHING:wifi", (
            f"No SWITCHING:wifi ack after SWITCH:wifi; saw "
            f"{status_collector.notifications!r}"
        )

        # Verdict: SWITCH_FAILED:wifi (no creds) or TRANSPORT:wifi_sta (the
        # bench device is provisioned — precondition not met, skip).
        verdict = await await_token(
            status_collector,
            (PAYLOAD_SWITCH_FAILED, "TRANSPORT:wifi_sta", "CONNECTED:"),
            _SWITCH_VERDICT_TIMEOUT_S,
        )
        if verdict is not None and not verdict.startswith(PAYLOAD_SWITCH_FAILED):
            pytest.skip(
                "Device has stored STA credentials (switch succeeded with "
                f"{verdict!r}) — the no-creds failure path cannot be witnessed "
                "on a provisioned bench device. Erase NVS to run this test."
            )
        assert verdict == "SWITCH_FAILED:wifi", (
            f"No SWITCH_FAILED:wifi within {_SWITCH_VERDICT_TIMEOUT_S}s; saw "
            f"{status_collector.notifications!r}"
        )

        # Revert contract: the device re-reports a non-wifi transport — the BLE
        # link this query travels over is itself proof BLE was never torn down.
        status_collector.reset()
        transport = await query_transport(client, status_collector)
        assert not transport.startswith("TRANSPORT:wifi"), (
            f"Device reports {transport!r} after a failed switch — it must have "
            "reverted to its prior (non-wifi) transport."
        )
