"""
User Story: A leftover small copy of a deleted photo is neither shown nor kept.

The contract says derived files "must never outlive the photo they were derived
from". The device does not own deletion — a human removes photos over USB MSC
with the firmware not in control — so it enforces the rule at the only two
moments it can: it never SERVES an orphan, and it reaps one the first time a
request looks for it.

Without the tier-2 existence gate this test gets a preview back for a photo
that 404s on the full tier, which is both a wrong picture under a valid id and
a contradiction of "asking for either level of a photo that does not exist
fails the same way it does today".
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import get_photo, tier_of  # noqa: E402
from usb_msc_conftest import (  # noqa: E402
    LOG_MSC_ACTIVE,
    LOG_MSC_RETURNED,
    TOKEN_MSC_OFF,
    TOKEN_MSC_ON,
)

pytestmark = [pytest.mark.usb_msc, pytest.mark.bleak]

_HANDOVER_TIMEOUT_S = 20.0


def _msc_mount_point() -> Path:
    """Where the host mounted the shared card, or None."""
    import subprocess

    try:
        out = subprocess.run(
            ["lsblk", "-rno", "MOUNTPOINT,LABEL,VENDOR"],
            capture_output=True, text=True, timeout=10,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    for line in out.splitlines():
        parts = line.split()
        if parts and parts[0].startswith("/") and "Baby" in line:
            return Path(parts[0])
    return None


def test_orphan_thumb_is_reaped(usb_msc_console, device_http_ip, captured_photo_id):
    """A thumb whose photo is gone is refused, then deleted."""
    console = usb_msc_console
    photo_id = captured_photo_id

    # Make sure a thumb exists for it.
    status, headers, _ = get_photo(device_http_ip, photo_id, size="preview")
    assert status == 200 and tier_of(headers) == "preview", "No thumb to orphan"

    console.send(TOKEN_MSC_ON)
    console.wait_for(LOG_MSC_ACTIVE, timeout=_HANDOVER_TIMEOUT_S)
    mount = _msc_mount_point()
    if mount is None:
        console.send(TOKEN_MSC_OFF)
        console.wait_for(LOG_MSC_RETURNED, timeout=_HANDOVER_TIMEOUT_S)
        pytest.skip("Host did not auto-mount the shared card; cannot stage an orphan")

    photo_file = mount / "photos" / f"photo_{photo_id:06d}.jpg"
    thumb_file = mount / "thumbs" / f"photo_{photo_id:06d}.jpg"
    assert thumb_file.exists(), f"No thumb on the card at {thumb_file}"
    photo_file.unlink()  # delete the photo, LEAVE the thumb
    import os

    os.sync()
    console.send(TOKEN_MSC_OFF)
    console.wait_for(LOG_MSC_RETURNED, timeout=_HANDOVER_TIMEOUT_S)

    mark = console.mark()
    status, _, _ = get_photo(device_http_ip, photo_id, size="preview")
    assert status == 404, (
        f"A preview for a deleted photo answered {status}. Asking for either "
        f"level of a photo that does not exist must fail exactly as it does "
        f"today — and the orphan must never be served as its picture."
    )
    assert "reaped orphan thumb" in "\n".join(console.lines[mark:]), \
        "The orphan was refused but not reaped"

    # And it is actually gone from the card.
    console.send(TOKEN_MSC_ON)
    console.wait_for(LOG_MSC_ACTIVE, timeout=_HANDOVER_TIMEOUT_S)
    mount = _msc_mount_point()
    still_there = mount is not None and (
        mount / "thumbs" / f"photo_{photo_id:06d}.jpg"
    ).exists()
    console.send(TOKEN_MSC_OFF)
    console.wait_for(LOG_MSC_RETURNED, timeout=_HANDOVER_TIMEOUT_S)
    assert not still_there, "The orphan thumb survived on the card"
