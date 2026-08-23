"""Reset, then connect straight to a known address so CAPTURE lands early.

The scan in capture_test.py costs ~10 s, which pushed the capture past even a
15 s warm-up budget. Connecting by address skips it, so the capture arrives a
few seconds after boot — inside the window, which is what actually exercises
the drain.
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
    """Refuse if anything already holds the serial port.

    Opening it pulses DTR/RTS, which resets the chip; doing that mid-upload
    aborts the write and leaves a half-programmed flash. Asking who holds the
    PORT is the real question -- an earlier pgrep-on-cmdline version matched its
    own shell and refused to run at all.
    """
    r = subprocess.run(['fuser', PORT], capture_output=True, text=True)
    pids = r.stdout.split()
    if pids:
        raise SystemExit(f'REFUSING: {PORT} is held by pid(s) {" ".join(pids)}')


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

    await asyncio.sleep(2.0)  # let it boot and start advertising
    notes = []
    try:
        async with BleakClient(ADDR, timeout=15.0) as client:
            await client.start_notify(STATUS, lambda _h, d: notes.append(d.decode('utf-8', 'replace')))
            print('connected, sending CAPTURE', flush=True)
            await client.write_gatt_char(CMD, b'CAPTURE', response=True)
            for _ in range(160):
                await asyncio.sleep(0.25)
                if any(n.startswith('PHOTO') for n in notes):
                    break
            print(f'notifies: {notes}', flush=True)
    except Exception as e:
        print(f'BLE failed: {e!r}', flush=True)

    await asyncio.sleep(1.5)
    stop.set()
    time.sleep(0.3)
    ser.close()
    with open(sys.argv[1], 'w') as f:
        f.write('\n'.join(lines) + '\n')
    print(f'wrote {len(lines)} lines', flush=True)

asyncio.run(main())
