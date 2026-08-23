"""
User Story: The picture the user just took comes back small and fast.

The nominal path for the whole feature: capture, then ask for the preview
immediately — which is what the app does, ~30 ms after the capture response,
while the device is very likely still generating it.
"""

import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import assert_jpeg, get_photo, is_preview, tier_of  # noqa: E402

# The point of the feature: a preview must be a small fraction of the archive.
_MAX_PREVIEW_FRACTION = 0.2
_PREVIEW_MAX_BYTES = 32768  # cfg::PREVIEW_MAX_BYTES


def test_preview_after_capture(device_http_ip, captured_photo_id):
    """Both levels come back, and the preview is dramatically smaller."""
    p_status, p_headers, p_body = get_photo(
        device_http_ip, captured_photo_id, size="preview"
    )
    assert p_status == 200, f"Preview answered {p_status}"
    assert is_preview(p_headers), (
        f"Asked for a preview, got tier '{tier_of(p_headers)}'. Either the "
        f"device could not produce one, or X-Photo-Size is wrong."
    )
    assert "image/jpeg" in p_headers.get("Content-Type", "")
    assert p_headers.get("Cache-Control") == "private, max-age=300", (
        f"Preview cache directive is {p_headers.get('Cache-Control')!r}; the "
        f"contract pins private/max-age=300 and forbids public or immutable."
    )
    assert_jpeg(p_body, "preview")
    assert int(p_headers["Content-Length"]) == len(p_body), \
        "Content-Length disagrees with the delivered preview"
    assert len(p_body) < _PREVIEW_MAX_BYTES, \
        f"Preview is {len(p_body)} bytes, past the device's own ceiling"

    f_status, f_headers, f_body = get_photo(device_http_ip, captured_photo_id)
    assert f_status == 200, f"Full photo answered {f_status}"
    assert tier_of(f_headers) == "full"
    assert f_headers.get("Cache-Control") == "no-cache", \
        "The full tier's cache directive must be untouched by this feature"
    assert_jpeg(f_body, "full photo")

    ratio = len(p_body) / len(f_body)
    assert ratio < _MAX_PREVIEW_FRACTION, (
        f"Preview is {ratio:.0%} of the full photo ({len(p_body)} vs "
        f"{len(f_body)} bytes) — not small enough to arrive in under a second."
    )
