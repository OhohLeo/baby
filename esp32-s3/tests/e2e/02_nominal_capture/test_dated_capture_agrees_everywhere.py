"""
E2E witness — a photo taken after a set is dated identically in the file,
the list and the header.

openapi.yaml: CaptureResult.taken_at == PhotoIndexEntry.taken_at ==
X-Photo-Taken-At (200 AND 304, both levels of detail) == the JPEG's own EXIF
DateTimeOriginal shifted back by OffsetTimeOriginal. X-Photo-Taken-At must be
listed in Access-Control-Expose-Headers.

Needs a device on Wi-Fi (DEVICE_IP). Tagged `bleak` (real hardware).
"""

import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from clock_http import (  # noqa: E402
    CLOCK_TOLERANCE_S,
    HEADER_TAKEN_AT,
    TAKEN_AT_PATTERN,
    exif_taken_at,
    http_json,
    set_clock_http,
)
from preview_http import get_photo, is_preview  # noqa: E402


def test_dated_capture_agrees_everywhere(device_http_ip):
    ip = device_http_ip
    status, _, _ = set_clock_http(ip, int(time.time()), 60)
    assert status == 200

    shutter = int(time.time())
    status, _, result = http_json(ip, "POST", "/capture")
    assert status == 200, f"POST /capture answered {status}: {result!r}"
    photo_id = result["id"]
    taken_at = result.get("taken_at")
    assert isinstance(taken_at, int), f"CaptureResult carries no taken_at: {result!r}"
    assert abs(taken_at - shutter) <= CLOCK_TOLERANCE_S + 2, (taken_at, shutter)

    status, _, index = http_json(ip, "GET", "/photos?limit=1")
    assert status == 200
    entry = index["photos"][0]
    assert entry["id"] == photo_id, index
    assert entry.get("taken_at") == taken_at, f"listing disagrees: {entry!r} vs {taken_at}"

    for size in (None, "preview"):
        status, headers, body = get_photo(ip, photo_id, size=size)
        assert status == 200
        value = headers.get(HEADER_TAKEN_AT)
        assert value is not None and TAKEN_AT_PATTERN.match(value), headers
        assert int(value) == taken_at, f"{size or 'full'}: header {value} != {taken_at}"
        assert HEADER_TAKEN_AT in headers.get("Access-Control-Expose-Headers", ""), headers
        if size is None or not is_preview(headers):
            assert exif_taken_at(body) == taken_at, "EXIF disagrees with taken_at"
        # The header rides the revalidation too.
        etag = headers.get("ETag")
        status, headers304, _ = get_photo(ip, photo_id, size=size, if_none_match=etag)
        assert status == 304
        assert headers304.get(HEADER_TAKEN_AT) == value, headers304
