"""
User Story: The user turns SD-card sharing off and back on without unplugging.

As a user with the device plugged into my computer,
When I turn sharing off, the drive disappears and the camera can use the card
again; when I turn it back on, the drive comes back — and throughout, the serial
console stays alive so I never lose contact with the device.

That last part is the property media-eject buys over a full USB detach: the MSC
medium goes away, but the USB device (and its CDC serial console) stays
enumerated. If a future change swapped in `tud_disconnect()`, this test would
fail on the very next assertion after the toggle — which is the point.
"""

import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
from usb_msc_conftest import (  # noqa: E402
    LOG_MSC_ACQUIRE,
    LOG_MSC_ACTIVE,
    LOG_MSC_RELEASE,
    LOG_MSC_RETURNED,
    LOG_SD_RESUMED,
    LOG_SD_SUSPENDED,
    LOG_SD_UNMOUNTED,
    LOG_SHARING_DISABLED,
    LOG_SHARING_ENABLED,
    TOKEN_MSC_OFF,
    TOKEN_MSC_ON,
)

pytestmark = pytest.mark.usb_msc


def test_usb_msc_off_then_on_round_trip(usb_msc_console):
    """USB_MSC_OFF releases the card, USB_MSC_ON takes it back."""
    console = usb_msc_console

    # The board is plugged into this machine, so a USB_MSC build takes the card
    # on its own at boot — that is the feature working, not a precondition to
    # arrange. Wait it out before toggling anything.
    console.wait_for(LOG_MSC_ACTIVE)

    # --- off: the drive must disappear and the card come back to the camera ---
    off_mark = console.mark()
    console.send(TOKEN_MSC_OFF)
    console.wait_for(LOG_SHARING_DISABLED, since=off_mark)
    console.wait_for(LOG_MSC_RELEASE, since=off_mark)
    console.wait_for(LOG_SD_RESUMED, since=off_mark)
    console.wait_for(LOG_MSC_RETURNED, since=off_mark)

    # The console answering at all after the toggle IS the CDC-survives-eject
    # assertion: every line above arrived over the same cable that just had its
    # mass-storage medium yanked.
    assert console.saw(LOG_MSC_RETURNED, since=off_mark)

    # --- on: the drive must come back, in the right order ---
    on_mark = console.mark()
    console.send(TOKEN_MSC_ON)
    console.wait_for(LOG_SHARING_ENABLED, since=on_mark)
    console.wait_for(LOG_MSC_ACQUIRE, since=on_mark)
    console.wait_for(LOG_MSC_ACTIVE, since=on_mark)

    # Ordering is the safety property, not just the presence of the lines: the
    # VFS must be latched shut and unmounted BEFORE the medium is presented to
    # the host, or the host and the camera would both be driving one card.
    suspended_at = console.index_of(LOG_SD_SUSPENDED, since=on_mark)
    unmounted_at = console.index_of(LOG_SD_UNMOUNTED, since=on_mark)
    active_at = console.index_of(LOG_MSC_ACTIVE, since=on_mark)
    assert suspended_at < active_at, (
        "SD access must be suspended before the medium is presented to the host"
    )
    assert unmounted_at < active_at, (
        "The FAT VFS must be unmounted before raw sectors are exposed over MSC"
    )


def test_usb_msc_toggle_is_idempotent(usb_msc_console):
    """A redundant toggle changes nothing — no thrash, no second handover.

    update() acts only on a change of desired owner. Were that ever to regress
    into acting on every tick, the drive would flicker on the host; here it
    shows up as a second acquire that should not exist.
    """
    console = usb_msc_console
    console.wait_for(LOG_MSC_ACTIVE)

    mark = console.mark()
    # Already allowed and already active: this must be a no-op.
    console.send(TOKEN_MSC_ON)
    time.sleep(3.0)

    assert not console.saw(LOG_MSC_ACQUIRE, since=mark), (
        "A redundant USB_MSC_ON re-ran the handover — update() is acting on "
        "state instead of on a change of desired owner"
    )
    assert not console.saw(LOG_MSC_RELEASE, since=mark)
