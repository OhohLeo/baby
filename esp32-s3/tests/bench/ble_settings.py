"""Exercise GET_CAM / SET_CAM over BLE against a real board.

Covers the contract's three interesting cases:
  1. GET_CAM answers with the full CAM:<csv>.
  2. An accepted SET_CAM: echoes CAM: with the new value.
  3. A REJECTED SET_CAM: emits nothing at all, and leaves settings unchanged.
"""
import asyncio, subprocess, sys, threading, time
import serial
from bleak import BleakClient

PORT = '/dev/ttyACM0'
ADDR = '20:6E:F1:B8:3B:C9'
CMD = 'a1b2c3d4-1234-5678-9abc-def012345679'
STATUS = 'a1b2c3d4-1234-5678-9abc-def01234567a'

lines, stop = [], threading.Event()


def refuse_if_flashing():
    r = subprocess.run(['fuser', PORT], capture_output=True, text=True)
    if r.stdout.split():
        raise SystemExit(f'REFUSING: {PORT} held by {r.stdout.strip()}')


def reader(ser):
    while not stop.is_set():
        try:
            b = ser.readline()
        except Exception:
            break
        if b:
            lines.append(b.decode('utf-8', 'replace').rstrip())


async def main():
    refuse_if_flashing()
    ser = serial.Serial(PORT, 115200, timeout=0.5)
    ser.dtr = False
    ser.rts = True
    time.sleep(0.1)
    ser.rts = False
    ser.reset_input_buffer()
    threading.Thread(target=reader, args=(ser,), daemon=True).start()
    await asyncio.sleep(2.0)

    notes = []
    ok = True

    async def send(payload, label, expect_notify=True, settle=2.5):
        nonlocal ok
        before = len(notes)
        await client.write_gatt_char(CMD, payload.encode(), response=True)
        await asyncio.sleep(settle)
        got = [n for n in notes[before:] if n.startswith('CAM:')]
        if expect_notify and not got:
            print(f'  FAIL {label}: expected a CAM: notify, got {notes[before:]}')
            ok = False
        elif not expect_notify and got:
            print(f'  FAIL {label}: expected NO notify, got {got}')
            ok = False
        else:
            print(f'  ok   {label}' + (f' -> {got[0]}' if got else ' (silent, as contracted)'))
        return got[0] if got else None

    async with BleakClient(ADDR, timeout=15.0) as client:
        await client.start_notify(STATUS, lambda _h, d: notes.append(d.decode('utf-8', 'replace')))
        await asyncio.sleep(0.5)

        print('1. GET_CAM')
        base = await send('GET_CAM', 'GET_CAM')

        print('2. accepted SET_CAM')
        got = await send('SET_CAM:light_frequency=hz60', 'light_frequency=hz60')
        if got and 'light_frequency=hz60' not in got:
            print(f'  FAIL: echo does not carry the new value: {got}')
            ok = False

        print('3. rejected SET_CAM (bad value) — must be SILENT')
        await send('SET_CAM:light_frequency=hz99', 'light_frequency=hz99', expect_notify=False)

        print('4. rejected SET_CAM (unknown key) — must be SILENT')
        await send('SET_CAM:shutter=fast', 'shutter=fast', expect_notify=False)

        print('5. rejected SET_CAM (out of range) — must be SILENT')
        await send('SET_CAM:exposure_bias=9', 'exposure_bias=9', expect_notify=False)

        print('6. GET_CAM again — rejections must have changed nothing')
        after = await send('GET_CAM', 'GET_CAM')
        if after and 'light_frequency=hz60' not in after:
            print(f'  FAIL: lost the accepted value: {after}')
            ok = False
        if after and 'exposure_bias=0' not in after:
            print(f'  FAIL: exposure_bias moved despite rejection: {after}')
            ok = False

        print('7. restore the 50 Hz default')
        await send('SET_CAM:light_frequency=hz50', 'light_frequency=hz50')

    stop.set()
    time.sleep(0.3)
    ser.close()
    with open(sys.argv[1], 'w') as f:
        f.write('\n'.join(lines) + '\n')
    print('\nRESULT:', 'PASS' if ok else 'FAIL')
    sys.exit(0 if ok else 1)

asyncio.run(main())
