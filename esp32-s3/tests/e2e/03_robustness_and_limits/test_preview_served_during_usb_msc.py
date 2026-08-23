"""
User Story: Pictures already on screen keep working while the card is plugged
into a computer.

The tier-1 (PSRAM) branch sits BEFORE storage::ensureMounted() in the handler
precisely so a cached preview is still served while a USB host owns the raw
sectors. The full photo cannot be — it lives on the card — so the two levels
diverge here, and that divergence is the test.
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import assert_jpeg, get_photo, tier_of  # noqa: E402
from usb_msc_conftest import (  # noqa: E402
    LOG_MSC_ACTIVE,
    LOG_MSC_RETURNED,
    TOKEN_MSC_OFF,
    TOKEN_MSC_ON,
)

pytestmark = [pytest.mark.usb_msc, pytest.mark.bleak]

_HANDOVER_TIMEOUT_S = 20.0


def test_preview_served_during_usb_msc(
    usb_msc_console, device_http_ip, captured_photo_id
):
    """RAM preview survives the handover; the SD-backed full photo does not."""
    console = usb_msc_console

    # Warm tier 1 before the card goes away.
    status, headers, _ = get_photo(device_http_ip, captured_photo_id, size="preview")
    assert status == 200 and tier_of(headers) == "preview", \
        "No cached preview to test with"

    console.send(TOKEN_MSC_ON)
    console.wait_for(LOG_MSC_ACTIVE, timeout=_HANDOVER_TIMEOUT_S)
    mark = console.mark()

    p_status, p_headers, p_body = get_photo(
        device_http_ip, captured_photo_id, size="preview"
    )
    assert p_status == 200, (
        f"Preview answered {p_status} while the host owned the card. Tier 1 is "
        f"pure RAM and must be served ahead of the mount check."
    )
    assert tier_of(p_headers) == "preview"
    assert_jpeg(p_body, "preview during MSC")

    f_status, _, _ = get_photo(device_http_ip, captured_photo_id)
    assert f_status == 503, (
        f"The full photo answered {f_status}; with the card handed over it "
        f"must report storage unavailable exactly as before this feature."
    )

    # The preview must have come from RAM, not by racing the host for the card.
    tail = "\n".join(console.lines[mark:])
    assert "served from thumb" not in tail, \
        "Tier 2 read the card while a USB host owned it"
    assert "SD bus busy" not in tail, "The preview path contended for the SD bus"

    console.send(TOKEN_MSC_OFF)
    console.wait_for(LOG_MSC_RETURNED, timeout=_HANDOVER_TIMEOUT_S)
