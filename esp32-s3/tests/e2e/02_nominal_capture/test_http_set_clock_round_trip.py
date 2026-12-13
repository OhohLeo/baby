"""
E2E witness — the phone (and the web app) sets the time over Wi-Fi.

openapi.yaml `POST /clock?utc=&utc_offset=` is BODILESS on purpose so a
browser sends it CORS-simple with no OPTIONS preflight; it answers with the
resulting ClockState, and `GET /clock` reads it back.

Needs a device on Wi-Fi (DEVICE_IP). Tagged `bleak` (real hardware).
"""

import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from clock_http import (  # noqa: E402
    WEB_ORIGIN,
    assert_clock_state,
    http_json,
    set_clock_http,
)


def test_http_set_clock_round_trip(device_http_ip):
    now = int(time.time())
    status, headers, state = set_clock_http(device_http_ip, now, -300)
    assert status == 200, f"POST /clock answered {status}: {state!r}"
    assert "application/json" in headers.get("Content-Type", "")
    assert headers.get("Access-Control-Allow-Origin") == WEB_ORIGIN, (
        "POST /clock must be readable cross-origin (web app)"
    )
    assert_clock_state(state, utc_near=now, utc_offset=-300)

    status, _, state = http_json(device_http_ip, "GET", "/clock")
    assert status == 200
    assert_clock_state(state, utc_near=int(time.time()), utc_offset=-300)

    # `%2B` is the only correct spelling of a '+' offset in a query string.
    now = int(time.time())
    status, _, state = set_clock_http(device_http_ip, now, "%2B60")
    assert status == 200, state
    assert_clock_state(state, utc_near=now, utc_offset=60)
