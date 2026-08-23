"""
User Story: Taking a photo also readies a small version of it, without slowing
the photo down.

THE ordering assertion for this feature. `[SAVED]` must appear BEFORE
`[PREVIEW]`, because the capture result is published to both transports and
`s_captureInFlight` is cleared before `producePendingPreview()` runs. Move the
downscale inline — the obvious "simplification" — and this test is what fails.

Runs under Wokwi: CameraMock serves a real 64x48 baseline JPEG, so the sim
exercises the same jpg2rgb565 -> fmt2jpg_cb pipeline the hardware runs.
"""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
from sim_support import run_or_skip_without_storage  # noqa: E402


def test_preview_produced_after_save(device):
    """A capture stores the photo first, then derives its preview."""
    device.wait_for_serial('Entering deep sleep')
    device.press_shutter_button(duration_ms=300)
    device.wait_for_serial('[BOOT] EXT1 wakeup')
    device.wait_for_serial('[PREVIEW]')

    run_or_skip_without_storage(
        device, timeout_ms=20000, scenario_name='preview_produced_after_save'
    )

    log = device.serial_log
    saved_at = log.find('[SAVED]')
    preview_at = log.find('[PREVIEW]')
    assert saved_at != -1, 'No [SAVED] line — the photo was never stored'
    assert preview_at != -1, 'No [PREVIEW] line — no preview was produced'
    assert saved_at < preview_at, (
        'The preview was produced BEFORE the photo was stored. Capture must '
        'be published to both transports first; see producePendingPreview().'
    )

    # 64x48 is below PREVIEW_MIN_WIDTH at every scale, so the mock frame is
    # previewed 1:1 — the pipeline still runs end to end.
    assert re.search(
        r'\[PREVIEW\] \d+: 64x48 -> 64x48 \(1/1\), \d+ bytes, '
        r'decode \d+ ms, encode \d+ ms',
        log,
    ), f'No well-formed [PREVIEW] measurement line in:\n{log[-2000:]}'

    assert '[PREVIEW] skipped' not in log, \
        'Preview skipped on a single capture — the pending-capture gate misfired'
    device.verify_file_written()
    device.verify_no_crash()
