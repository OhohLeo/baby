"""
User Story: Waiting for a preview never wedges the device.

The handler waits up to HTTP_PREVIEW_WAIT_TIMEOUT_MS (1500 ms) inside
WebServer::handleClient() on loopTask, which serves one connection at a time —
so for that window every other TCP request queues. This test documents that
stall rather than pretending it does not exist, and bounds it: /health must
still be answered, and no watchdog may fire.

The wait is only reachable while a generation for the REQUESTED id is actually
in flight, so at most one request can ever be waiting — concurrent 1.5 s stalls
are impossible by construction.
"""

import json
import sys
import threading
import time
import urllib.request
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import get_photo  # noqa: E402

# 1.5 s device-side wait + transfer + slack. Comfortably inside the app's own
# 5 s first-attempt HTTP budget, which is the point.
_HEALTH_BUDGET_S = 5.0


def test_preview_wait_is_bounded(device_http_ip):
    """A preview requested mid-generation resolves, and /health still answers."""
    req = urllib.request.Request(f"http://{device_http_ip}/capture", method="POST")
    with urllib.request.urlopen(req, timeout=30.0) as resp:
        photo_id = json.loads(resp.read())["id"]

    health = {}

    def poll_health():
        started = time.monotonic()
        try:
            with urllib.request.urlopen(
                f"http://{device_http_ip}/health", timeout=_HEALTH_BUDGET_S * 2
            ) as resp:
                health["status"] = resp.status
        except Exception as exc:  # noqa: BLE001 - recorded, asserted below
            health["error"] = repr(exc)
        health["elapsed"] = time.monotonic() - started

    worker = threading.Thread(target=poll_health, daemon=True)
    started = time.monotonic()
    worker.start()
    status, _, _ = get_photo(device_http_ip, photo_id, size="preview")
    worker.join(timeout=_HEALTH_BUDGET_S * 3)
    preview_elapsed = time.monotonic() - started

    assert status == 200, f"Preview answered {status}"
    assert health.get("status") == 200, (
        f"GET /health did not answer while a preview was in flight: {health}. "
        f"The wait must stay well inside the app's 5 s first-attempt budget, "
        f"or a stalled poll could be read as the device being unreachable."
    )
    assert health["elapsed"] < _HEALTH_BUDGET_S, (
        f"/health took {health['elapsed']:.2f}s behind the preview request — "
        f"past the app's first-attempt HTTP timeout."
    )
    assert preview_elapsed < _HEALTH_BUDGET_S, \
        f"The preview request itself took {preview_elapsed:.2f}s"
