"""
User Story: The device keeps a bounded number of previews ready in memory and
the rest on the card.

Proves BOTH tiers are live. Without SD persistence the oldest ids would fall
back to the full photo once the PSRAM cache rolls over; with it, every id
stays previewable and the older ones are served from the card.
"""

import json
import sys
import urllib.request
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import get_photo, tier_of  # noqa: E402

_CACHE_SLOTS = 3  # cfg::PHOTO_PREVIEW_CACHE_SLOTS
_CAPTURES = _CACHE_SLOTS + 2


def test_preview_lru_and_thumb_tiers(device_http_ip):
    """Every captured photo stays previewable past the cache depth."""
    ids = []
    for _ in range(_CAPTURES):
        req = urllib.request.Request(f"http://{device_http_ip}/capture", method="POST")
        with urllib.request.urlopen(req, timeout=30.0) as resp:
            ids.append(json.loads(resp.read())["id"])

    tiers = {}
    for photo_id in ids:  # oldest first
        status, headers, _ = get_photo(device_http_ip, photo_id, size="preview")
        assert status == 200, f"Photo {photo_id} answered {status}"
        tiers[photo_id] = tier_of(headers)

    previewed = [i for i, t in tiers.items() if t == "preview"]
    assert len(previewed) == len(ids), (
        f"Only {len(previewed)}/{len(ids)} photos were previewable: {tiers}. "
        f"Past the {_CACHE_SLOTS}-slot RAM cache the thumb tier should still "
        f"serve them — SD persistence is what makes the feature complete."
    )
