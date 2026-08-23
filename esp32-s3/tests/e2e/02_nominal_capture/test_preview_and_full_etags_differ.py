"""
User Story: A cached preview is never mistaken for the full photo.

Also THE regression guard for X-Photo-Size's placement. The device queues the
header above the If-None-Match branch so it rides the 304 as well as the 200;
move that sendHeader() below the branch — the natural-looking tidy-up — and
every revalidation loses the header, so a client whose whole substitution test
is "is this header `preview`?" starts misreading warm cache hits as fallbacks.
Nothing else in the suite notices. This does.
"""

import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import HEADER_PHOTO_SIZE, get_photo, is_preview, tier_of  # noqa: E402


def test_preview_and_full_etags_differ(device_http_ip, captured_photo_id):
    """Distinct validators per tier, and the tier header rides every response."""
    _, p_headers, _ = get_photo(device_http_ip, captured_photo_id, size="preview")
    _, f_headers, _ = get_photo(device_http_ip, captured_photo_id)
    if not is_preview(p_headers):
        pytest.skip("No preview available for this photo; nothing to compare")

    p_etag = p_headers["ETag"]
    f_etag = f_headers["ETag"]
    assert p_etag != f_etag, "The two levels share a cache validator"
    assert p_etag.startswith('"p') and "-p-" in p_etag, (
        f"Preview validator {p_etag!r} lacks the -p- tier infix that makes "
        f"collision with the full tier impossible."
    )
    assert "-p-" not in f_etag, (
        f"Full validator {f_etag!r} changed shape — client caches populated "
        f"before this feature would all be invalidated."
    )

    # Same-tier revalidation -> 304, and the tier header must survive it.
    for size, etag, expected in (
        ("preview", p_etag, "preview"),
        (None, f_etag, "full"),
    ):
        status, headers, _ = get_photo(
            device_http_ip, captured_photo_id, size=size, if_none_match=etag
        )
        assert status == 304, f"{expected} tier did not revalidate to 304 ({status})"
        assert HEADER_PHOTO_SIZE in headers, (
            f"The {expected} 304 carries no {HEADER_PHOTO_SIZE} header. It is "
            f"queued above the If-None-Match branch precisely so it rides the "
            f"304 — a warm client would now misread every revalidation."
        )
        assert tier_of(headers) == expected, (
            f"304 reported tier '{tier_of(headers)}', expected '{expected}'"
        )

    # Cross-tier revalidation must NOT match.
    status, _, body = get_photo(
        device_http_ip, captured_photo_id, size="preview", if_none_match=f_etag
    )
    assert status == 200 and len(body) > 0, (
        "The full photo's validator matched a preview request — the two tiers "
        "collide in the cache."
    )
