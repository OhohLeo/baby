"""
E2E witness — a SWITCH during an in-flight capture is rejected WITHOUT
aborting the capture (exclusive-energy-modes busy contract).

feature.md §2 / esp32_spec.md: in-flight work wins. A `SWITCH:wifi` landing
while a `CAPTURE` is still running must be answered `SWITCH_FAILED:wifi`
(BLE parity of the HTTP 409 CAPTURE_IN_PROGRESS) while the capture itself
still completes and delivers its own verdict — `PHOTO:<id>` (durably stored)
or `PHOTO_FAILED`. Neither silence nor an aborted capture is acceptable: the
app trusts that a rejected switch changed nothing.

RACE WINDOW: the capture takes ~400 ms + SD-write variance, and the SWITCH
write only exercises the busy arm if it lands inside that window. Back-to-back
writes on a live GATT link reliably do on the bench; if the capture happens to
finish first the device legitimately answers `SWITCHING:wifi` instead — that
run proves nothing about the busy arm, so it SKIPS (explicitly, with the
observed tokens) rather than green-washing or failing.

Requires a real ESP32-S3 (not Wokwi). Tagged `bleak`. ~20 s wall-clock.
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
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

# Capture verdict budget — mirrors the app's PHOTO_CAPTURE_TIMEOUT_MS (15 s):
# camera + JPEG encode + durable SD write + notify latency.
_PHOTO_VERDICT_TIMEOUT_S = 15.0
_SWITCH_VERDICT_TIMEOUT_S = 10.0


@pytest.mark.asyncio
async def test_switch_busy_during_capture(real_ble_device, status_collector):
    """CAPTURE then SWITCH:wifi → SWITCH_FAILED:wifi, and PHOTO still arrives."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    async with BleakClient(real_ble_device) as client:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0)
            is not None
        ), "No LINK_READY on connect"

        # Back-to-back: the second write goes out as soon as the first is
        # acked at ATT level — well inside the capture's storage window.
        await client.write_gatt_char(CHAR_COMMAND, b"CAPTURE", response=True)
        await client.write_gatt_char(CHAR_COMMAND, b"SWITCH:wifi", response=True)

        # The switch verdict. Busy arm hit → SWITCH_FAILED:wifi. Capture won
        # the race → SWITCHING:wifi (accepted) — skip, see the docstring.
        switch_verdict = await await_token(
            status_collector,
            (PAYLOAD_SWITCH_FAILED, PAYLOAD_SWITCHING),
            _SWITCH_VERDICT_TIMEOUT_S,
        )
        if switch_verdict is not None and switch_verdict.startswith(PAYLOAD_SWITCHING):
            pytest.skip(
                "Capture completed before the SWITCH landed (saw "
                f"{switch_verdict!r}) — busy-rejection window not hit this run; "
                f"tokens: {status_collector.notifications!r}"
            )
        assert switch_verdict == "SWITCH_FAILED:wifi", (
            f"No SWITCH_FAILED:wifi busy rejection; saw "
            f"{status_collector.notifications!r}"
        )

        # The in-flight capture was NOT aborted by the rejected switch: its own
        # verdict still arrives. PHOTO_FAILED is accepted — a bench camera/SD
        # hiccup is a capture-path concern, not a switch-abort — but SILENCE
        # here means the switch killed the capture, which is the regression.
        # The contract orders nothing between the two verdicts: a fast capture
        # can deliver PHOTO:<id> BEFORE the busy rejection, and the collector's
        # cursor has already walked past it while waiting for SWITCH_FAILED.
        photo_verdict = next(
            (
                t
                for t in status_collector.notifications
                if t.startswith(("PHOTO:", "PHOTO_FAILED"))
            ),
            None,
        ) or await await_token(
            status_collector, ("PHOTO:", "PHOTO_FAILED"), _PHOTO_VERDICT_TIMEOUT_S
        )
        assert photo_verdict is not None, (
            "Capture never delivered PHOTO:<id>/PHOTO_FAILED after the rejected "
            "switch — the in-flight capture was aborted; tokens: "
            f"{status_collector.notifications!r}"
        )

        # And the link this ran over is still the live control channel — the
        # rejected switch tore nothing down.
        assert client.is_connected
