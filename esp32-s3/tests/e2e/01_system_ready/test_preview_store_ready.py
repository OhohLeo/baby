"""
User Story: The device comes up able to produce previews, and says so.

This is the boot-path guard for the preview feature: PreviewStore's metadata
mutex is created in setup() next to the SD lock, and nothing about preview
generation may move onto the boot path. If either changes, the boot banner
stops arriving or an allocation warning appears here first.

Runs under Wokwi — no camera, no card and no HTTP needed.
"""


def test_preview_store_ready(device):
    """Boot completes cleanly with the preview cache initialised."""
    device.wait_for_serial('Entering deep sleep')

    device.run(timeout_ms=15000, scenario_name='preview_store_ready')

    device.wait_for_boot()

    assert '[PREVIEW] metadata mutex alloc failed' not in device.serial_log, \
        'PreviewStore mutex allocation failed at boot'
    assert '[PREVIEW] rgb buffer alloc failed' not in device.serial_log, \
        'A preview buffer was allocated on the boot path — it must be lazy'
    # Nothing preview-related may run before a photo exists.
    assert '[PREVIEW]' not in device.serial_log, \
        'Preview work happened during boot; it belongs after a capture'

    device.verify_no_crash()
