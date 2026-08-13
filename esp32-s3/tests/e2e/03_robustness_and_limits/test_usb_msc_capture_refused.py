"""
E2E witness — a photo requested while the host owns the SD card is REFUSED, and
the refusal is scoped to the sharing window.

`feature.md` §2/§4: "Photo capture is refused, not silently dropped, while the
host owns the card", and an in-flight write always completes before the handover.
The refusal happens in `requestCapture()`, upstream of any SD access, so the
assertions are (a) the refusal is logged, (b) nothing reached storage after it,
and (c) captures work again once the card comes back — i.e. the block is a
window, not a latch that sticks.

Needs BOTH transports: the serial console to drive the hot toggle and read the
verdict, and BLE to deliver the CAPTURE. Requires a real ESP32-S3 running a
`USB_MSC=1` build; both fixtures skip (never fail) when the bench cannot
provide that. ~30 s wall-clock.
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
from bleak_conftest import (  # noqa: E402
    CHAR_COMMAND,
    CHAR_STATUS,
    PAYLOAD_LINK_READY,
    _bleak_available,
    await_token,
)
from usb_msc_conftest import (  # noqa: E402
    LOG_CAPTURE_REFUSED,
    LOG_MSC_ACTIVE,
    LOG_MSC_RETURNED,
    TOKEN_MSC_OFF,
    TOKEN_MSC_ON,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

pytestmark = [pytest.mark.usb_msc, pytest.mark.bleak]

# The refusal is logged from the same loop() iteration that drains the GATT
# write, so it lands fast; this budget is BLE round-trip jitter only.
_REFUSAL_TIMEOUT_S = 10.0
# Camera + JPEG encode + durable SD write + notify latency, same as the other
# capture witnesses.
_PHOTO_VERDICT_TIMEOUT_S = 15.0


@pytest.mark.asyncio
async def test_capture_refused_while_host_owns_card(usb_msc_console, real_ble_device):
    """CAPTURE during MSC → logged refusal, and nothing written to the card."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    console = usb_msc_console
    console.send(TOKEN_MSC_ON)
    console.wait_for(LOG_MSC_ACTIVE)

    mark = console.mark()
    async with BleakClient(real_ble_device) as client:
        assert client.is_connected
        # No notification subscription needed: the refusal is a serial-log
        # assertion, and the device answers a refused CAPTURE with no verdict.
        await client.write_gatt_char(CHAR_COMMAND, b"CAPTURE", response=True)

    console.wait_for(LOG_CAPTURE_REFUSED, timeout=_REFUSAL_TIMEOUT_S, since=mark)

    # The refusal must be a real short-circuit, not an attempt that ran and
    # failed late somewhere in storage. Nothing may have touched the card.
    tail = console.lines[mark:]
    for forbidden in ("saveFile:", "SD init attempt", "[SAVED]"):
        assert not any(forbidden in line for line in tail), (
            f"'{forbidden}' appeared after a refused capture — the attempt "
            "reached storage instead of being refused upstream in requestCapture()"
        )


@pytest.mark.asyncio
async def test_capture_recovers_after_card_returns(
    usb_msc_console, real_ble_device, status_collector
):
    """Once the card is back with the camera, CAPTURE is accepted again.

    Guards the resume half of the gate: `resumeCameraAfterMsc()` must clear
    `s_captureBlocked`, or sharing once would disable the camera until reboot.
    """
    if not _bleak_available():
        pytest.skip("bleak not installed")

    console = usb_msc_console
    console.wait_for(LOG_MSC_ACTIVE)

    release_mark = console.mark()
    console.send(TOKEN_MSC_OFF)
    console.wait_for(LOG_MSC_RETURNED, since=release_mark)

    mark = console.mark()
    async with BleakClient(real_ble_device) as client:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0) is not None
        ), "No LINK_READY on connect"

        await client.write_gatt_char(CHAR_COMMAND, b"CAPTURE", response=True)

        # A verdict of either kind proves the attempt RAN. PHOTO_FAILED is
        # accepted — a bench camera/SD hiccup is a capture-path concern, not
        # evidence that the USB gate stayed shut. Silence is the regression.
        verdict = await await_token(
            status_collector, ("PHOTO:", "PHOTO_FAILED"), _PHOTO_VERDICT_TIMEOUT_S
        )
        assert verdict is not None, (
            "No PHOTO:/PHOTO_FAILED verdict after the card returned to the "
            f"camera; tokens: {status_collector.notifications!r}"
        )

    assert not console.saw(LOG_CAPTURE_REFUSED, since=mark), (
        "Capture still refused after the card was returned — s_captureBlocked "
        "was not cleared by resumeCameraAfterMsc()"
    )
