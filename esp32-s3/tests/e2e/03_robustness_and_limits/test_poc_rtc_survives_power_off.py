"""
E2E witness — on the battery-backed board, a photo taken after a full
power-off is dated before any reconnection.

Waveshare POC only (PCF85063A). The operator removes and restores power
between the two phases; the boot then seeds the clock from the RTC
(`[CLOCK] seeded from RTC`) and the very first button capture is dated.

Manual: set POC_POWER_CYCLE=1 and run with `pytest -s` (it prompts). Tagged
`bleak` (real hardware).
"""

import os
import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from clock_http import CLOCK_TOLERANCE_S, http_json, set_clock_http  # noqa: E402


@pytest.mark.skipif(os.environ.get("POC_POWER_CYCLE") != "1",
                    reason="manual POC power-cycle witness (set POC_POWER_CYCLE=1)")
def test_poc_rtc_survives_power_off(device_http_ip):
    ip = device_http_ip
    status, _, _ = set_clock_http(ip, int(time.time()), 60)
    assert status == 200
    time.sleep(2.0)  # let loop() persist the RTC and the NVS offset

    input("Remove ALL power (USB and battery), wait 10 s, restore it, then press "
          "the shutter once. Press Enter right after the shutter click... ")
    shutter = int(time.time())
    input("Reconnect the device to the same network (DEVICE_IP), then press Enter... ")

    status, _, index = http_json(ip, "GET", "/photos?limit=1")
    assert status == 200, index
    entry = index["photos"][0]
    assert "taken_at" in entry, f"capture after power-off is undated: {entry!r}"
    assert abs(entry["taken_at"] - shutter) <= CLOCK_TOLERANCE_S + 3, (entry, shutter)
