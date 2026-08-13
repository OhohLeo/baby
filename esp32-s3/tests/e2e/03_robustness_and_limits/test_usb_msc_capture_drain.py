"""
E2E witness — a photo being written when sharing starts finishes FIRST.

`feature.md` §2: "An in-progress photo write always completes before the card is
handed over — the handover never interrupts a write." This is the guarantee that
keeps a torn JPEG (and a half-updated FAT) off the card, and it is enforced by
`pauseCameraForMsc()` draining the Core-1 capture task before the VFS is
unmounted.

The assertion is an ORDERING one, which is what makes it meaningful: the capture
verdict must appear in the log strictly before the unmount. A run where the
handover raced ahead would still show both lines — just in the wrong order.

RACE WINDOW: a capture takes ~400 ms plus SD-write variance, and USB_MSC_ON only
exercises the drain if it lands inside that window. Back-to-back over two
transports reliably does on the bench; when the capture finishes first the run
proves nothing about the drain, so it SKIPS explicitly rather than green-washing.

Requires a real ESP32-S3 running a `USB_MSC=1` build. ~30 s wall-clock.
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
    LOG_MSC_ACTIVE,
    LOG_MSC_RETURNED,
    LOG_SD_UNMOUNTED,
    TOKEN_MSC_OFF,
    TOKEN_MSC_ON,
)

try:
    from bleak import BleakClient
except ImportError:  # pragma: no cover
    BleakClient = None  # type: ignore[assignment]

pytestmark = [pytest.mark.usb_msc, pytest.mark.bleak]

_PHOTO_VERDICT_TIMEOUT_S = 15.0
# The drain itself is bounded by cfg::USB_MSC_CAPTURE_DRAIN_TIMEOUT_MS (15 s);
# allow the handover that follows it on top.
_HANDOVER_AFTER_DRAIN_TIMEOUT_S = 25.0

_DRAIN_LOG = "Waiting for in-flight capture before sharing SD over USB"


@pytest.mark.asyncio
async def test_inflight_capture_completes_before_handover(
    usb_msc_console, real_ble_device, status_collector
):
    """CAPTURE, then USB_MSC_ON mid-write → the write finishes, then the unmount."""
    if not _bleak_available():
        pytest.skip("bleak not installed")

    console = usb_msc_console

    # Start from the camera owning the card, so the capture can actually run.
    console.send(TOKEN_MSC_OFF)
    console.wait_for(LOG_MSC_RETURNED)

    mark = console.mark()
    async with BleakClient(real_ble_device) as client:
        assert client.is_connected
        await client.start_notify(CHAR_STATUS, status_collector)
        assert (
            await await_token(status_collector, (PAYLOAD_LINK_READY,), 15.0) is not None
        ), "No LINK_READY on connect"

        await client.write_gatt_char(CHAR_COMMAND, b"CAPTURE", response=True)
        # Immediately: aim to land inside the camera + SD-write window.
        console.send(TOKEN_MSC_ON)

        verdict = await await_token(
            status_collector, ("PHOTO:", "PHOTO_FAILED"), _PHOTO_VERDICT_TIMEOUT_S
        )
        assert verdict is not None, (
            "The capture never delivered a verdict — the handover aborted it "
            f"instead of draining it; tokens: {status_collector.notifications!r}"
        )

    if not console.saw(_DRAIN_LOG, since=mark):
        pytest.skip(
            "The capture completed before USB_MSC_ON landed — the drain path "
            "was not exercised this run (no 'waiting for in-flight capture' "
            "line). Re-run to retry the race."
        )

    console.wait_for(
        LOG_MSC_ACTIVE, timeout=_HANDOVER_AFTER_DRAIN_TIMEOUT_S, since=mark
    )

    # The ordering that is the whole point: the drain announced itself, and the
    # VFS was only torn down afterwards.
    drain_at = console.index_of(_DRAIN_LOG, since=mark)
    unmount_at = console.index_of(LOG_SD_UNMOUNTED, since=mark)
    assert drain_at < unmount_at, (
        "The SD card was unmounted before the in-flight capture was drained — "
        "a photo write can be torn by the handover"
    )
