"""
User Story: A device that cannot store photos gains no new failure mode from
this feature.

A preview is only ever derived from a photo that reached the card, and the
generation call sits after the durable write in the Core-1 pipeline. With no SD
the capture fails upstream of all of it, so not one [PREVIEW] line — of any
kind, warnings included — may appear.

This is the companion to test_missing_sd_graceful: same scenario, asserting
that the preview feature added nothing to that path.
"""

from pathlib import Path


def test_preview_no_sd_never_errors(device):
    """No card: the capture fails as before and no preview work is attempted."""
    diagram = Path(device.project_dir) / 'tests' / 'e2e' / 'diagram_no_sd.json'

    device.wait_for_serial('Entering deep sleep')
    device.press_shutter_button(duration_ms=300)
    device.wait_for_serial('SD init failed')
    device.wait_for_serial('Entering deep sleep')

    device.run(timeout_ms=20000, scenario_name='preview_no_sd_never_errors',
               diagram_file=str(diagram))

    device.wait_for_boot()
    device.verify_error_log(r'SD init failed')

    assert 'SAVED' not in device.serial_log, \
        'No photo should be saved when the SD card is missing'
    assert '[PREVIEW]' not in device.serial_log, (
        'Preview work ran without a stored photo. A preview is derived from '
        'the archived frame; no archive must mean no preview, silently.'
    )
    device.verify_entered_sleep()
    device.verify_no_crash()
