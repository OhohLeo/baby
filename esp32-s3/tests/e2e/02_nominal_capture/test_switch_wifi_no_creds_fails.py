"""
E2E witness — SWITCH:wifi without stored STA credentials fails loudly and
reverts (exclusive-energy-modes: a failed switch is surfaced, never silent).

Wire contract (gatt-profile.yaml Command block / feature.md AC #7): the device
acks an accepted switch with `SWITCHING:wifi`, then — with no NVS credentials
to rejoin — answers `SWITCH_FAILED:wifi` (the 503-parity failure) and stays on
its prior transport. A follow-up STATUS must re-report a non-wifi transport:
the device never half-switches.

State-conditional witness — the bench's credential state selects which
contract branch is asserted, and BOTH are strict (no skip):
  - unprovisioned device → SWITCHING:wifi, then SWITCH_FAILED:wifi and a
    non-wifi transport re-report (the failure path this file is named for);
  - provisioned device → the switch legitimately SUCCEEDS: after the accept
    ack the firmware brings Wi-Fi up and fully tears BLE down
    (exclusive-energy-modes), so the BLE link must drop — the expected end
    of the BLE session, exactly what the app treats as a completed switch.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`. ~30 s wall-clock (the
failure includes the firmware's bounded STA association attempt).
"""

import asyncio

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
# Success branch: notify flush window + NimBLE deinit after TRANSPORT:wifi_*.
_BLE_TEARDOWN_TIMEOUT_S = 30.0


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

        # Verdict: SWITCH_FAILED:wifi (no creds) or the success tokens (the
        # bench device is provisioned — assert THAT contract branch instead).
        verdict = await await_token(
            status_collector,
            (PAYLOAD_SWITCH_FAILED, "TRANSPORT:wifi_sta", "CONNECTED:"),
            _SWITCH_VERDICT_TIMEOUT_S,
        )
        if verdict is not None and not verdict.startswith(PAYLOAD_SWITCH_FAILED):
            # Provisioned branch: the switch completes and the exclusivity
            # invariant demands a full BLE teardown — observable here as the
            # central being disconnected. That drop is the EXPECTED end of
            # the BLE session (the app's `expectingBleTeardown`), and it is
            # the strongest on-hardware proof of `wifi active ⇒ BLE down`.
            loop = asyncio.get_running_loop()
            deadline = loop.time() + _BLE_TEARDOWN_TIMEOUT_S
            while client.is_connected and loop.time() < deadline:
                await asyncio.sleep(0.5)
            assert not client.is_connected, (
                f"Switch succeeded ({verdict!r}) but the BLE central is still "
                f"connected after {_BLE_TEARDOWN_TIMEOUT_S}s — the inactive "
                "radio must be fully torn down (exclusivity invariant)."
            )
            return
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
