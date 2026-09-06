"""
Wi-Fi throughput bench against a live board, from the computer's side.

Drives the bench methodology documented in lib/BootConfig/BootConfig.h:
  1. ping            -> latency/jitter; hundreds of ms = power save or RF trouble
  2. GET /perftest   -> the radio/TCP path alone (RAM-sourced pattern, no SD)
  3. GET /photos/<n> -> adds the SD_MMC read path; the delta vs perftest is the SD cost

The firmware logs its own view of every bulk transfer
(`perftest: ... kbit/s (RSSI ...)`); cross-check it against the numbers printed
here — they should agree within a few percent.

Usage:
  python3 tests/bench/wifi_throughput.py [ip] [--runs N] [--bytes B1,B2,...]
                                         [--photo <id>] [--no-ping]

The IP falls back to DEVICE_IP from the environment, then from the repo-root
.env (same convention as tests/e2e/preview_http.py). The device's HTTP server
is single-connection: everything here is sequential on purpose.
"""

import argparse
import json
import os
import statistics
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[3]

# Device-side clamps and deadline (include/Config.h, HttpServer.cpp): perftest
# serves 64 KiB..4 MiB and drops the client after 30 s, so the client timeout
# just needs to sit comfortably above that.
PERFTEST_MIN = 64 * 1024
PERFTEST_MAX = 4 * 1024 * 1024
HTTP_TIMEOUT_S = 60.0
DEFAULT_SIZES = "65536,262144,1048576"


def read_dotenv_device_ip() -> str:
    env_file = _REPO_ROOT / ".env"
    if not env_file.is_file():
        return ""
    for line in env_file.read_text().splitlines():
        line = line.strip()
        if line.startswith("DEVICE_IP="):
            return line.split("=", 1)[1].strip()
    return ""


def http_get(url: str, timeout: float = HTTP_TIMEOUT_S):
    """GET -> (status, headers, body, elapsed_s). Never raises on an HTTP
    error status; the caller gets it as a value (preview_http.py convention)."""
    req = urllib.request.Request(url, method="GET")
    start = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read()
            return resp.status, dict(resp.headers), body, time.monotonic() - start
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read(), time.monotonic() - start


def mbit_per_s(nbytes: int, elapsed_s: float) -> float:
    return (nbytes * 8) / elapsed_s / 1e6 if elapsed_s > 0 else 0.0


def check_status(ip: str):
    status, _, body, elapsed = http_get(f"http://{ip}/status", timeout=10.0)
    if status != 200:
        print(f"[FAIL] GET /status -> HTTP {status}; is {ip} the right address?")
        sys.exit(1)
    info = json.loads(body)
    print(f"[status] mode={info.get('mode')} ssid={info.get('ssid')} "
          f"ip={info.get('ip')} rssi={info.get('rssi')} dBm "
          f"({elapsed * 1000:.0f} ms round-trip)")
    return info


def run_ping(ip: str):
    """20 echoes at 5/s; returns (loss_pct, avg_ms) or None if unparseable."""
    print(f"\n== ping {ip} (20 echoes) ==")
    proc = subprocess.run(
        ["ping", "-c", "20", "-i", "0.2", "-q", ip],
        capture_output=True, text=True,
    )
    out = proc.stdout.strip()
    print(out)
    loss_pct, avg_ms = None, None
    for line in out.splitlines():
        if "packet loss" in line:
            for token in line.split(","):
                if "packet loss" in token:
                    loss_pct = float(token.strip().split("%")[0])
        if line.startswith(("rtt", "round-trip")):
            # rtt min/avg/max/mdev = 1.2/3.4/5.6/0.7 ms
            avg_ms = float(line.split("=")[1].strip().split("/")[1])
    if avg_ms is None:
        print("[warn] could not parse ping output; skipping the latency verdict")
        return None
    return loss_pct, avg_ms


def bench_perftest(ip: str, sizes, runs: int):
    """-> {size: [Mbit/s per run]}"""
    results = {}
    for size in sizes:
        clamped = min(PERFTEST_MAX, max(PERFTEST_MIN, size))
        if clamped != size:
            print(f"[warn] {size} bytes is outside the device clamp; using {clamped}")
        print(f"\n== GET /perftest?bytes={clamped}  x{runs} ==")
        rates = []
        for i in range(runs):
            status, _, body, elapsed = http_get(f"http://{ip}/perftest?bytes={clamped}")
            if status != 200:
                print(f"  run {i + 1}: HTTP {status} — skipped")
                continue
            rate = mbit_per_s(len(body), elapsed)
            rates.append(rate)
            print(f"  run {i + 1}: {len(body)} bytes in {elapsed:.2f} s = {rate:.2f} Mbit/s")
        results[clamped] = rates
    return results


def bench_photo(ip: str, photo_id: str, runs: int):
    print(f"\n== GET /photos/{photo_id}  x{runs} ==")
    rates = []
    for i in range(runs):
        status, headers, body, elapsed = http_get(f"http://{ip}/photos/{photo_id}")
        if status != 200:
            print(f"  run {i + 1}: HTTP {status} — skipped")
            continue
        if body[:2] != b"\xff\xd8" or body[-2:] != b"\xff\xd9":
            print(f"  run {i + 1}: body is not a complete JPEG (SOI/EOI) — skipped")
            continue
        advertised = headers.get("Content-Length")
        if advertised is not None and int(advertised) != len(body):
            print(f"  run {i + 1}: Content-Length {advertised} != body {len(body)} — skipped")
            continue
        rate = mbit_per_s(len(body), elapsed)
        rates.append(rate)
        print(f"  run {i + 1}: {len(body)} bytes in {elapsed:.2f} s = {rate:.2f} Mbit/s")
    return rates


def stats_line(label: str, rates) -> float:
    """Prints one summary row; returns the median (0.0 when empty)."""
    if not rates:
        print(f"  {label:<22} no successful run")
        return 0.0
    med = statistics.median(rates)
    dev = statistics.stdev(rates) if len(rates) > 1 else 0.0
    print(f"  {label:<22} min {min(rates):5.2f}  median {med:5.2f}  "
          f"max {max(rates):5.2f}  stdev {dev:4.2f}  Mbit/s")
    return med


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("ip", nargs="?", default="",
                        help="device IP (default: DEVICE_IP from env or repo-root .env)")
    parser.add_argument("--runs", type=int, default=5, help="runs per size (default 5)")
    parser.add_argument("--bytes", default=DEFAULT_SIZES,
                        help=f"comma-separated perftest sizes (default {DEFAULT_SIZES})")
    parser.add_argument("--photo", default=None, metavar="ID",
                        help="also bench GET /photos/<ID> (adds the SD path)")
    parser.add_argument("--no-ping", action="store_true", help="skip the ping phase")
    args = parser.parse_args()

    ip = args.ip or os.environ.get("DEVICE_IP", "").strip() or read_dotenv_device_ip()
    if not ip:
        parser.error("no device IP: pass it as an argument or set DEVICE_IP")
    sizes = [int(s) for s in args.bytes.split(",") if s.strip()]

    check_status(ip)
    ping_result = None if args.no_ping else run_ping(ip)
    perftest = bench_perftest(ip, sizes, args.runs)
    photo_rates = bench_photo(ip, args.photo, args.runs) if args.photo else None

    print("\n== summary ==")
    medians = {}
    for size, rates in perftest.items():
        medians[size] = stats_line(f"perftest {size // 1024} KiB", rates)
    photo_median = None
    if photo_rates is not None:
        photo_median = stats_line(f"photos/{args.photo}", photo_rates)

    print("\n== verdict ==")
    if ping_result is not None:
        loss, avg = ping_result
        if avg > 100:
            print(f"- ping avg {avg:.0f} ms: power save not disarmed, or RF trouble "
                  "(BootConfig.h bench methodology). Fix latency before chasing throughput.")
        elif loss and loss > 0:
            print(f"- {loss:.0f}% ping loss: RF trouble (distance, congestion, interference).")
        else:
            print(f"- ping avg {avg:.1f} ms, {loss:.0f}% loss: the link itself is healthy.")
    best = max(medians.values(), default=0.0)
    if 0 < best < 1.5:
        print(f"- perftest tops out at {best:.2f} Mbit/s: consistent with the lwIP "
              "SND_BUF ~5.7 KB ceiling of the prebuilt Arduino libs "
              "(HttpServer.cpp:35, tests/bench/README.md).")
    elif best >= 1.5:
        print(f"- perftest reaches {best:.2f} Mbit/s.")
    for size, rates in perftest.items():
        if len(rates) > 1 and statistics.median(rates) > 0:
            spread = statistics.stdev(rates) / statistics.median(rates)
            if spread > 0.5:
                print(f"- run-to-run spread at {size // 1024} KiB is high "
                      f"(stdev/median {spread:.0%}): unstable link — check RSSI, "
                      "channel congestion, power save.")
    if photo_median is not None and photo_median > 0 and best > 0:
        print(f"- photo path runs at {photo_median / best:.0%} of the raw radio/TCP "
              "rate; the rest is the SD_MMC 1-bit read path.")


if __name__ == "__main__":
    main()
