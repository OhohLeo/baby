"""
User Story: A card that changed under the device never leaves a stale picture
behind.

The device-side half of the 300 s preview TTL. `max-age=300` is the CLIENT's
window; the DEVICE bounds its own exposure to zero by dropping the RAM cache
whenever the card may have changed (resumeAfterMsc) or ids may have been
reissued (reconcileWithStorage). Without this, a five-minute stale window would
be the device's problem too, not just the client's.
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


def test_preview_cache_cleared_on_msc(
    usb_msc_console, device_http_ip, captured_photo_id
):
    """A USB handover drops the RAM cache; the card becomes authoritative."""
    console = usb_msc_console

    _, headers, before = get_photo(device_http_ip, captured_photo_id, size="preview")
    assert tier_of(headers) == "preview", "No cached preview to invalidate"
    etag_before = headers["ETag"]

    mark = console.mark()
    console.send(TOKEN_MSC_ON)
    console.wait_for(LOG_MSC_ACTIVE, timeout=_HANDOVER_TIMEOUT_S)
    console.send(TOKEN_MSC_OFF)
    console.wait_for(LOG_MSC_RETURNED, timeout=_HANDOVER_TIMEOUT_S)

    tail = "\n".join(console.lines[mark:])
    assert "[PREVIEW] cache cleared (msc-resume)" in tail, (
        "The preview cache was not dropped after the card came back. A USB "
        "host had write access; nothing cached against an id can be trusted."
    )

    mark_after = console.mark()
    status, headers, after = get_photo(
        device_http_ip, captured_photo_id, size="preview"
    )
    assert status == 200 and tier_of(headers) == "preview", \
        "The thumb tier did not repopulate after the cache was dropped"
    assert "served from thumb" in "\n".join(console.lines[mark_after:]), (
        "Served from RAM after a clear — the cache was not actually dropped"
    )
    # Byte identity across the tiers is what keeps a client's cached ETag valid
    # across an eviction; without it every clear would waste a revalidation.
    assert after == before, "Tier 2 returned different bytes than tier 1"
    assert headers["ETag"] == etag_before, \
        "The validator changed between the RAM and card tiers"
