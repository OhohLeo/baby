"""
User Story: the camera warm-up never runs on the simulated camera path.

As a developer,
When I run the firmware in Wokwi CI,
Then no warm-up frame draining happens,
So that test_capture_latency_unchanged keeps measuring what it claims to.

This is the guard for a load-bearing assumption, not a feature test. The warm-up
(cfg::CAMERA_WARMUP_BUDGET_MS) spends up to 800 ms draining frames so the
sensor's exposure and white-balance loops have converged before the keeper
frame. It lives entirely in CameraReal.cpp, which is compiled out of the wokwi
env — the mock camera has no 3A loops to converge, so there is nothing to wait
for.

That is why the shutter -> [SAVED] budget in
02_nominal_capture/test_capture_latency_unchanged.py is still meaningful: it
measures a path the warm-up cannot touch. If the drain ever leaks onto the mock
path, that latency test would silently start measuring warm-up instead of
capture, and its recorded baseline would drift with the warm-up constant rather
than with the capture work it exists to police.

Fails loudly here rather than degrading quietly there.
"""


def test_camera_warmup_absent_in_sim(device):
    """The simulated camera path must never drain warm-up frames."""
    device.run(timeout_ms=5000, scenario_name='camera_warmup_absent_in_sim')

    device.verify_no_crash()

    assert 'Camera profile: SIMULATED' in device.serial_log, \
        'Precondition: this test is only meaningful on the mock camera path'

    assert '[CAM] warmup' not in device.serial_log, (
        'The warm-up drain leaked into the simulated camera path. '
        'It belongs to CameraReal only; on the mock there are no sensor 3A '
        'loops to converge. Left in place it would corrupt the shutter -> '
        '[SAVED] baseline in test_capture_latency_unchanged.'
    )
