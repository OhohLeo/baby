"""
User Story: a recognisable picture is on screen quickly.

The measurement that settles the device-side latency budget. The ceiling here
is deliberately loose (2 s) so RF conditions cannot make CI flaky — the VALUE
is the point, and it is printed for the record.
"""

import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import assert_jpeg, get_photo, is_preview  # noqa: E402

# Catches a real regression without hostage-taking on RF conditions.
_CEILING_S = 2.0


def test_preview_time_to_first_picture(device_http_ip, captured_photo_id, capsys):
    """Measure and bound capture-response -> last preview byte."""
    started = time.monotonic()
    status, headers, body = get_photo(
        device_http_ip, captured_photo_id, size="preview"
    )
    elapsed = time.monotonic() - started

    assert status == 200, f"Preview answered {status}"
    assert is_preview(headers), "Fell back to the full photo — cannot time the preview"
    assert_jpeg(body, "preview")

    with capsys.disabled():
        print(
            f"\n[e2e_tested] preview id={captured_photo_id} "
            f"bytes={len(body)} time_to_picture={elapsed * 1000:.0f}ms"
        )

    assert elapsed < _CEILING_S, (
        f"Preview took {elapsed:.2f}s from the capture response — past the "
        f"{_CEILING_S:.0f}s regression ceiling."
    )
