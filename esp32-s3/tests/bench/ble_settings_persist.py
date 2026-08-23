"""Set a non-default value, hard-reset, and check it survived.

NVS persistence is the one claim the round-trip test cannot cover: everything
there happens within a single boot, so a purely in-RAM implementation would
pass it.
"""
import asyncio, subprocess, sys, time
import serial
from bleak import BleakClient

PORT, ADDR = '/dev/ttyACM0', '20:6E:F1:B8:3B:C9'
CMD = 'a1b2c3d4-1234-5678-9abc-def012345679'
STATUS = 'a1b2c3d4-1234-5678-9abc-def01234567a'


def reset():
    r = subprocess.run(['fuser', PORT], capture_output=True, text=True)
    if r.stdout.split():
        raise SystemExit(f'REFUSING: {PORT} held by {r.stdout.strip()}')
    with serial.Serial(PORT, 115200, timeout=0.5) as ser:
        ser.dtr = False
        ser.rts = True
        time.sleep(0.1)
        ser.rts = False


async def talk(payloads):
    notes = []
    async with BleakClient(ADDR, timeout=20.0) as c:
        await c.start_notify(STATUS, lambda _h, d: notes.append(d.decode('utf-8', 'replace')))
        await asyncio.sleep(0.5)
        for p in payloads:
            await c.write_gatt_char(CMD, p.encode(), response=True)
            await asyncio.sleep(2.5)
    return [n for n in notes if n.startswith('CAM:')]


async def main():
    ok = True
    reset(); await asyncio.sleep(2.5)
    print('write a non-default value (exposure_bias=-2, orientation=mirror)')
    got = await talk(['SET_CAM:exposure_bias=-2', 'SET_CAM:orientation=mirror'])
    print(' ', got[-1] if got else 'NO ECHO')
    if not got or 'exposure_bias=-2' not in got[-1] or 'orientation=mirror' not in got[-1]:
        print('  FAIL: write did not take'); ok = False

    print('hard reset (power-cycle equivalent: EN pulse, not a warm restart)')
    reset(); await asyncio.sleep(3.5)

    print('read back after reboot')
    got = await talk(['GET_CAM'])
    print(' ', got[-1] if got else 'NO ECHO')
    if not got:
        print('  FAIL: no reply after reboot'); ok = False
    else:
        if 'exposure_bias=-2' not in got[-1]:
            print('  FAIL: exposure_bias did not persist'); ok = False
        if 'orientation=mirror' not in got[-1]:
            print('  FAIL: orientation did not persist'); ok = False

    print('restore defaults')
    await talk(['SET_CAM:exposure_bias=0', 'SET_CAM:orientation=normal'])

    print('\nRESULT:', 'PASS' if ok else 'FAIL')
    sys.exit(0 if ok else 1)

asyncio.run(main())
