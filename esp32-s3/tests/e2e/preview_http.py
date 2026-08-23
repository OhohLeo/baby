"""
Shared HTTP helpers for the photo detail-tier witnesses.

Kept out of the test files because six of them need the same three things:
a raw request that exposes response HEADERS (the substitution signal lives in
one), the tier-detection rule, and JPEG structure checks.
"""

import urllib.error
import urllib.request

# Which level of detail a response actually carries.
HEADER_PHOTO_SIZE = "X-Photo-Size"
SIZE_PREVIEW = "preview"
SIZE_FULL = "full"

DEFAULT_TIMEOUT_S = 20.0


def get_photo(ip: str, photo_id, size=None, if_none_match=None,
              timeout: float = DEFAULT_TIMEOUT_S):
    """GET /photos/{id}[?size=...] -> (status, headers, body).

    Never raises on an HTTP error status: a 304 and a 404 are both expected
    outcomes in these tests, so the caller gets them as values.
    """
    url = f"http://{ip}/photos/{photo_id}"
    if size is not None:
        url += f"?size={size}"
    req = urllib.request.Request(url, method="GET")
    if if_none_match is not None:
        req.add_header("If-None-Match", if_none_match)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()


def tier_of(headers) -> str:
    """The contract's substitution test, in one place.

    An ABSENT header means `full`: firmware predating this feature ignores the
    query parameter entirely and sends no header, which counts as the same
    substitution. Anything that is not exactly `preview` is a substitution.
    """
    return headers.get(HEADER_PHOTO_SIZE, SIZE_FULL)


def is_preview(headers) -> bool:
    return tier_of(headers) == SIZE_PREVIEW


def assert_jpeg(body: bytes, what: str = "body"):
    """Structural JPEG check: SOI ... EOI."""
    assert len(body) > 4, f"{what} is too short to be a JPEG ({len(body)} bytes)"
    assert body[:2] == b"\xff\xd8", f"{what} does not start with the JPEG SOI marker"
    assert body[-2:] == b"\xff\xd9", f"{what} does not end with the JPEG EOI marker"


# --- bench fixtures -------------------------------------------------------

import os  # noqa: E402

import pytest  # noqa: E402


@pytest.fixture
def device_http_ip():
    """The device's IP for the HTTP-only witnesses.

    These tests exercise the photo endpoint, not provisioning, so they take the
    address as bench configuration (`DEVICE_IP` in the environment or the
    repo-root `.env`) instead of re-running a BLE join in each one. Skips —
    never fails — when the bench cannot provide it, matching every other
    hardware-dependent fixture in this suite.
    """
    ip = os.environ.get("DEVICE_IP", "").strip()
    if not ip:
        try:
            from bleak_conftest import _read_dotenv, _REPO_ROOT

            ip = _read_dotenv(_REPO_ROOT / ".env").get("DEVICE_IP", "").strip()
        except Exception:  # pragma: no cover - bench-only path
            ip = ""
    if not ip:
        pytest.skip(
            "DEVICE_IP not set (environment or repo-root .env) — needs a real "
            "ESP32-S3 reachable over HTTP"
        )
    status, _, _ = get_photo(ip, 999999, size=None)
    if status not in (200, 404):
        pytest.skip(f"Device at {ip} did not answer the photo endpoint ({status})")
    return ip


@pytest.fixture
def captured_photo_id(device_http_ip):
    """Trigger one capture over HTTP and return its id."""
    import json
    import urllib.request

    req = urllib.request.Request(f"http://{device_http_ip}/capture", method="POST")
    with urllib.request.urlopen(req, timeout=30.0) as resp:
        if resp.status != 200:
            pytest.skip(f"POST /capture answered {resp.status}; cannot make a photo")
        return json.loads(resp.read())["id"]
