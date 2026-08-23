"""
User Story: A photo with no preview still shows — it just takes as long as it
does today.

The substitution has to be both invisible as an error and visible as a fact:
the client gets 200 with the full bytes, and X-Photo-Size tells it so, so it
can skip the redundant second request. No status code may appear that did not
exist before the feature.
"""

import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import assert_jpeg, get_photo, tier_of  # noqa: E402

# One more than cfg::PHOTO_PREVIEW_CACHE_SLOTS, to push the first photo out.
_EVICTING_CAPTURES = 4


def test_preview_falls_back_to_full(device_http_ip, captured_photo_id):
    """An un-previewable photo degrades to the full photo, detectably."""
    import json
    import urllib.request

    for _ in range(_EVICTING_CAPTURES):
        req = urllib.request.Request(f"http://{device_http_ip}/capture", method="POST")
        with urllib.request.urlopen(req, timeout=30.0) as resp:
            json.loads(resp.read())

    status, headers, body = get_photo(
        device_http_ip, captured_photo_id, size="preview"
    )
    assert status == 200, (
        f"A preview miss answered {status}. The contract forbids any error "
        f"that exists only because of this feature — a miss serves the full "
        f"photo instead."
    )
    assert_jpeg(body, "fallback body")

    if tier_of(headers) == "full":
        # The substitution happened: it must be detectable and byte-exact.
        _, plain_headers, plain_body = get_photo(device_http_ip, captured_photo_id)
        assert body == plain_body, \
            "The fallback body differs from the plain full photo"
        assert headers.get("Cache-Control") == "no-cache", \
            "A fallback must carry the FULL tier's cache directive, not the preview's"
    else:
        # Still previewed — the SD thumb tier covered the eviction, which is
        # the design working, not a failure.
        assert tier_of(headers) == "preview"
