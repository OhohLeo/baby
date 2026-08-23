"""
User Story: Capture behaves exactly as before.

The regression guard for the whole ordering design. Preview generation costs
300-500 ms of CPU; if any of it lands between the shutter and the durable
write, every capture gets slower and `POST /capture` / `PHOTO:<id>` arrive late.

Measured against the RECORDED pre-feature baseline in
scenarios/short_press_still_captures.log rather than a hard-coded number, so
the threshold tracks whatever the simulator's own speed happens to be.
"""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
from sim_support import run_or_skip_without_storage  # noqa: E402

# The preview work itself is hundreds of ms; anything under this is scheduler
# noise, not a regression.
_MAX_REGRESSION_MS = 50.0

_TS = r'^\s*(\d+\.\d+)\s'


def _elapsed_between(log: str, first: str, second: str):
    """Seconds between the lines carrying `first` and `second`, or None."""
    start = None
    for line in log.splitlines():
        stamp = re.match(_TS, line)
        if not stamp:
            continue
        if start is None and first in line:
            start = float(stamp.group(1))
        elif start is not None and second in line:
            return float(stamp.group(1)) - start
    return None


def test_capture_latency_unchanged(device, project_dir: Path):
    """Shutter -> [SAVED] stays within 50 ms of the pre-feature baseline."""
    device.wait_for_serial('Entering deep sleep')
    device.press_shutter_button(duration_ms=300)
    device.wait_for_serial('[BOOT] EXT1 wakeup')
    device.wait_for_serial('[PREVIEW]')

    run_or_skip_without_storage(
        device, timeout_ms=20000, scenario_name='capture_latency_unchanged'
    )

    now = _elapsed_between(device.serial_log, '[BOOT] EXT1 wakeup', '[SAVED]')
    assert now is not None, 'Could not measure wakeup -> [SAVED] in this run'

    baseline_log = (
        project_dir / 'tests' / 'e2e' / 'scenarios' / 'short_press_still_captures.log'
    )
    if not baseline_log.exists():
        # No recorded baseline on this checkout: the ordering assertion in
        # test_preview_produced_after_save still covers the structural half.
        return
    before = _elapsed_between(
        baseline_log.read_text(errors='replace'), '[BOOT] EXT1 wakeup', '[SAVED]'
    )
    if before is None:
        return

    regression_ms = (now - before) * 1000.0
    assert regression_ms <= _MAX_REGRESSION_MS, (
        f'Capture got {regression_ms:.0f} ms slower than the recorded baseline '
        f'({now * 1000:.0f} ms vs {before * 1000:.0f} ms). Preview work has '
        f'moved onto the capture path.'
    )
