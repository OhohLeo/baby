"""
User Story: An impatient double-tap is never slowed down by preview work.

`producePendingPreview()` checks `s_captureInFlight` before starting the
decode, because jpg2rgb565() is a single uninterruptible call. A capture that
arrives while the previous photo's preview is pending must win: the preview is
dropped (that photo is served full) and the second capture starts immediately.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
from sim_support import run_or_skip_without_storage  # noqa: E402


def test_preview_skipped_during_burst(device):
    """A second press pre-empts the first photo's preview, not the reverse."""
    device.wait_for_serial('Entering deep sleep')
    device.press_shutter_button(duration_ms=300)
    device.wait_for_serial('[BOOT] EXT1 wakeup')
    device.wait_for_serial('SAVED')
    device.press_shutter_button(duration_ms=300)
    device.wait_for_serial('[PREVIEW]')

    run_or_skip_without_storage(
        device, timeout_ms=30000, scenario_name='preview_skipped_during_burst'
    )

    log = device.serial_log
    saved_count = log.count('[SAVED]')
    assert saved_count >= 2, (
        f'Expected two stored photos from two presses, saw {saved_count}. '
        f'A pre-empted preview must never cost a capture.'
    )
    # At least one photo got a real preview: the skip is a pre-emption, not a
    # latch that disables the feature for the rest of the session.
    assert 'bytes, decode' in log, \
        'No preview was ever produced across the burst'
    device.verify_no_crash()
