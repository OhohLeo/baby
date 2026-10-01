"""Build-speed knob: cache SCons implicit dependencies (#include scans).

Wired in from platformio.ini's [base] as `extra_scripts = pre:...`. Without
it, even a no-op `pio run -e poc` spends ~75 s re-scanning every source's
#includes across the Arduino-ESP32 framework's hundreds of include dirs —
and build.sh --deploy used to pay that twice.

Trade-off (SCons --implicit-cache): a header newly added to an include dir
that sits EARLIER on the search path than the one currently resolved is not
noticed. Changes to existing headers and sources are still tracked. If a
build ever looks stale, `pio run -t clean` (or IMPLICIT_CACHE=0) fixes it.
"""

import os

Import("env")  # noqa: F821 - injected by PlatformIO

if os.environ.get("IMPLICIT_CACHE", "1").strip().lower() not in ("0", "false", "no", "off"):
    SetOption("implicit_cache", 1)  # noqa: F821 - SCons global
