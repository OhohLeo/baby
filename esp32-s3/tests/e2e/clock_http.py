"""
Shared helpers for the device-clock witnesses (rtc-photo-time).

Contract: contracts/http/openapi.yaml `GET`/`POST /clock`, schema `ClockState`,
`PhotoIndexEntry.taken_at`, `CaptureResult.taken_at`, header
`X-Photo-Taken-At`; contracts/ble/gatt-profile.yaml `GET_CLOCK`,
`SET_CLOCK:<utc>,<utc_offset>` and the `CLOCK:<csv>` Status token.
"""

import json
import re
import struct
import urllib.error
import urllib.request

CLOCK_UTC_MIN = 1704067200  # 2024-01-01T00:00:00Z
CLOCK_UTC_MAX = 2145916799  # 2037-12-31T23:59:59Z
HEADER_TAKEN_AT = "X-Photo-Taken-At"
TAKEN_AT_PATTERN = re.compile(r"^[0-9]{1,10}$")
CLOCK_TOLERANCE_S = 2

DEFAULT_TIMEOUT_S = 20.0


# What a browser adds to the web app's cross-origin requests. The device's CORS
# layer echoes it back in Access-Control-Allow-Origin (credentials mode), so a
# request without it gets no Allow-Origin at all — test with one.
WEB_ORIGIN = "http://localhost:8081"


def http(
    ip: str,
    method: str,
    path: str,
    timeout: float = DEFAULT_TIMEOUT_S,
    headers: dict | None = None,
):
    """Bodiless request -> (status, headers, body). Never raises on HTTP errors."""
    req = urllib.request.Request(f"http://{ip}{path}", method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()


def http_json(ip: str, method: str, path: str, headers: dict | None = None):
    status, headers, body = http(ip, method, path, headers=headers)
    return status, headers, (json.loads(body) if body else None)


def set_clock_http(ip: str, utc: int, utc_offset: int):
    # No body, no Content-Type: the CORS-simple request the contract requires.
    return http_json(
        ip,
        "POST",
        f"/clock?utc={utc}&utc_offset={utc_offset}",
        headers={"Origin": WEB_ORIGIN},
    )


def assert_clock_state(state, *, utc_near=None, utc_offset=None):
    """Validate a ClockState object against the schema, then the values."""
    assert isinstance(state, dict), f"ClockState is not an object: {state!r}"
    assert set(state) <= {"set", "utc", "utc_offset"}, f"extra keys: {state!r}"
    assert isinstance(state.get("set"), bool), f"`set` missing or not boolean: {state!r}"
    if not state["set"]:
        assert "utc" not in state and "utc_offset" not in state, (
            f"utc/utc_offset must be ABSENT when set is false, got {state!r}"
        )
        return
    assert isinstance(state.get("utc"), int) and isinstance(state.get("utc_offset"), int), state
    assert CLOCK_UTC_MIN <= state["utc"] <= CLOCK_UTC_MAX, state
    assert -720 <= state["utc_offset"] <= 840 and state["utc_offset"] % 15 == 0, state
    if utc_near is not None:
        assert abs(state["utc"] - utc_near) <= CLOCK_TOLERANCE_S, (
            f"device utc {state['utc']} not within {CLOCK_TOLERANCE_S}s of {utc_near}"
        )
    if utc_offset is not None:
        assert state["utc_offset"] == utc_offset, state


def parse_clock_csv(token: str) -> dict:
    """`CLOCK:set=1,utc=…,utc_offset=…` -> dict, by the CAM:<csv> grammar."""
    assert token.startswith("CLOCK:"), token
    out = {}
    body = token.split(":", 1)[1]
    for pair in body.split(","):
        key, _, value = pair.partition("=")
        out[key] = value
    return out


def exif_taken_at(jpeg: bytes):
    """Independent EXIF reader: DateTimeOriginal - OffsetTimeOriginal -> epoch.

    Deliberately NOT the firmware's parser: a TIFF walk written from the Exif
    2.31 spec, so the firmware's writer is checked against a second reading.
    Returns None when the photo carries no stamp.
    """
    import datetime as _dt

    assert jpeg[:2] == b"\xff\xd8", "not a JPEG"
    pos = 2
    while pos + 4 <= len(jpeg) and jpeg[pos] == 0xFF:
        marker = jpeg[pos + 1]
        if marker in (0xDA, 0xD9):
            return None
        seg_len = struct.unpack(">H", jpeg[pos + 2:pos + 4])[0]
        seg = jpeg[pos + 4:pos + 2 + seg_len]
        if marker == 0xE1 and seg[:6] == b"Exif\x00\x00":
            tiff = seg[6:]
            end = "<" if tiff[:2] == b"II" else ">"
            ifd0 = struct.unpack(end + "I", tiff[4:8])[0]

            def entries(off):
                n = struct.unpack(end + "H", tiff[off:off + 2])[0]
                for i in range(n):
                    e = off + 2 + 12 * i
                    tag, typ, cnt = struct.unpack(end + "HHI", tiff[e:e + 8])
                    yield tag, typ, cnt, tiff[e + 8:e + 12]

            exif_off = next(struct.unpack(end + "I", v)[0]
                            for t, _, _, v in entries(ifd0) if t == 0x8769)
            fields = {}
            for tag, typ, cnt, val in entries(exif_off):
                if tag in (0x9003, 0x9011) and typ == 2:
                    off = struct.unpack(end + "I", val)[0] if cnt > 4 else None
                    raw = tiff[off:off + cnt] if off is not None else val[:cnt]
                    fields[tag] = raw.rstrip(b"\x00").decode()
            local = _dt.datetime.strptime(fields[0x9003], "%Y:%m:%d %H:%M:%S")
            sign = -1 if fields[0x9011][0] == "-" else 1
            hh, mm = fields[0x9011][1:].split(":")
            offset = sign * (int(hh) * 60 + int(mm))
            utc = local.replace(tzinfo=_dt.timezone.utc) - _dt.timedelta(minutes=offset)
            return int(utc.timestamp())
        pos += 2 + seg_len
    return None
