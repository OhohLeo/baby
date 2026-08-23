"""
User Story: The new level-of-detail parameter is understood, and a bad one
never produces a new kind of error.

The contract is explicit that no status code may exist that did not exist
before this feature. `?size=preview`, `?size=bogus` and no parameter at all
must therefore all behave identically for a photo that does not exist: the
same 404 the endpoint gives today.

Needs a device on Wi-Fi with an HTTP surface (bleak-marked, real hardware).
"""

import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import get_photo  # noqa: E402

_ABSENT_ID = 999998


def test_preview_route_accepts_size(device_http_ip):
    """An unknown size degrades to full; no new status code appears."""
    seen = {}
    for size in (None, "preview", "bogus", "full"):
        status, headers, _ = get_photo(device_http_ip, _ABSENT_ID, size=size)
        seen[str(size)] = status
        assert status == 404, (
            f"GET /photos/{_ABSENT_ID}"
            f"{'' if size is None else '?size=' + size} answered {status}; "
            f"a missing photo must fail exactly as it does today (404)."
        )
        assert "application/json" in headers.get("Content-Type", ""), (
            "The error body shape changed for the size-parameter path"
        )
    assert len(set(seen.values())) == 1, f"Statuses diverged across tiers: {seen}"
