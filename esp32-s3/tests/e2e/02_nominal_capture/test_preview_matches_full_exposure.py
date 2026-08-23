"""
User Story: The preview and the full photo are the same picture, so the app's
cross-fade is invisible.

This is the gate that keeps the preview derived from the ARCHIVED frame. A
second sensor exposure would land a few hundred milliseconds later with
independently re-converged AE/AWB, and these four assertions are what would
catch it: brightness, colour, correlation, and aspect ratio.

Needs Pillow on the bench host; skips cleanly without it.
"""

import io
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.bleak

sys.path.insert(0, str(Path(__file__).parent.parent))
from preview_http import get_photo, is_preview  # noqa: E402

_MAX_LUMA_DRIFT = 0.05
_MAX_RB_DRIFT = 0.05
_MIN_CORRELATION = 0.95
_MAX_ASPECT_DRIFT = 0.005  # cfg::PREVIEW_ASPECT_TOLERANCE_PPT


def _stats(image):
    pixels = list(image.convert("RGB").getdata())
    n = len(pixels)
    r = sum(p[0] for p in pixels) / n
    g = sum(p[1] for p in pixels) / n
    b = sum(p[2] for p in pixels) / n
    luma = 0.299 * r + 0.587 * g + 0.114 * b
    return luma, (r / b if b > 0 else 0.0)


def _correlation(a, b):
    xa = list(a.convert("L").resize((32, 24)).getdata())
    xb = list(b.convert("L").resize((32, 24)).getdata())
    n = len(xa)
    ma, mb = sum(xa) / n, sum(xb) / n
    cov = sum((xa[i] - ma) * (xb[i] - mb) for i in range(n))
    va = sum((v - ma) ** 2 for v in xa) ** 0.5
    vb = sum((v - mb) ** 2 for v in xb) ** 0.5
    return cov / (va * vb) if va > 0 and vb > 0 else 0.0


def test_preview_matches_full_exposure(device_http_ip, captured_photo_id):
    """Same instant, same exposure, same colour, same shape."""
    Image = pytest.importorskip(
        "PIL.Image", reason="Pillow is needed to compare the two levels"
    )

    _, p_headers, p_body = get_photo(device_http_ip, captured_photo_id, size="preview")
    assert is_preview(p_headers), "No preview to compare against the full photo"
    _, _, f_body = get_photo(device_http_ip, captured_photo_id)

    preview = Image.open(io.BytesIO(p_body))
    full = Image.open(io.BytesIO(f_body))

    # Aspect ratio: a mismatch would letterbox differently and shift the layout
    # at the moment of the swap.
    ar_preview = preview.width / preview.height
    ar_full = full.width / full.height
    drift = abs(ar_preview - ar_full) / ar_full
    assert drift <= _MAX_ASPECT_DRIFT, (
        f"Aspect ratio drifts {drift:.2%} between {preview.size} and "
        f"{full.size} — the picture would change shape when the full photo lands."
    )

    p_luma, p_rb = _stats(preview)
    f_luma, f_rb = _stats(full)
    luma_drift = abs(p_luma - f_luma) / max(f_luma, 1.0)
    rb_drift = abs(p_rb - f_rb) / max(f_rb, 1e-6)
    assert luma_drift <= _MAX_LUMA_DRIFT, (
        f"Brightness differs by {luma_drift:.1%} — the two levels are not the "
        f"same exposure (a second sensor grab would look exactly like this)."
    )
    assert rb_drift <= _MAX_RB_DRIFT, (
        f"Colour balance differs by {rb_drift:.1%} — AE/AWB re-converged "
        f"between the two levels."
    )

    corr = _correlation(preview, full)
    assert corr >= _MIN_CORRELATION, (
        f"Preview and full photo correlate at only {corr:.2f} — they are not "
        f"the same instant."
    )
