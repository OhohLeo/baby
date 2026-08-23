"""Reset the board and capture its boot serial log.

Same DTR/RTS pulse the bench harness uses (tests/e2e/bleak_conftest.py):
DTR low + RTS high then low reboots into the app rather than the ROM loader,
which is what gets a deep-sleeping board to cold-boot without a button press.
"""
import sys, time, serial

port = sys.argv[1] if len(sys.argv) > 1 else '/dev/ttyACM0'
secs = float(sys.argv[2]) if len(sys.argv) > 2 else 12.0

with serial.Serial(port, 115200, timeout=0.5) as ser:
    ser.dtr = False
    ser.rts = True
    time.sleep(0.1)
    ser.rts = False
    ser.reset_input_buffer()
    t0 = time.time()
    while time.time() - t0 < secs:
        line = ser.readline()
        if line:
            sys.stdout.write(line.decode('utf-8', 'replace'))
            sys.stdout.flush()
