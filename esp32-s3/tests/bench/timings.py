"""Pull the lifecycle timing markers out of a captured boot log."""
import json, re, sys

WANT = re.compile(
    r'Logger initialized|Camera initialized|warmup|light frequency|Camera profile|'
    r'self-test verdict|cold boot|EXT1 wakeup|SAVED|Photo captured|PREVIEW|'
    r'Entering deep sleep|Connectivity mode', re.I)

rows = []
for line in open(sys.argv[1], errors='replace'):
    # Log frames are JSON but the serial stream interleaves NimBLE debug output,
    # so scan for embedded objects rather than parsing whole lines.
    for m in re.finditer(r'\{"name":"esp32".*?"v":0\}', line):
        try:
            e = json.loads(m.group(0))
        except json.JSONDecodeError:
            continue
        if WANT.search(e.get('msg', '')):
            rows.append((e['time'], e['tag'], e['msg']))

rows.sort()
prev = None
for t, tag, msg in rows:
    delta = '' if prev is None else f'  (+{t - prev} ms)'
    print(f'{t:>7} ms  {tag:<8} {msg}{delta}')
    prev = t
