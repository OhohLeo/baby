"""CLI regression checks; no compilation or physical upload."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
FIRMWARE = ROOT / "esp32-s3"


class BuildCliTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        directory = Path(self.temp.name)
        self.log = directory / "calls"
        self.port = directory / "serial"
        self.port.touch()
        mock = directory / "pio"
        mock.write_text(
            '#!/usr/bin/env bash\n'
            'printf "%s\\n" "$*" >> "$CLI_TEST_LOG"\n'
            '[[ "${CLI_TEST_FAIL:-0}" != 1 ]]\n'
        )
        mock.chmod(0o755)
        self.env = dict(os.environ, PATH=f"{directory}:{os.environ['PATH']}",
                        CLI_TEST_LOG=str(self.log))

    def invoke(self, script, *args):
        return subprocess.run(["bash", str(script), *args], cwd=ROOT,
                              env=self.env, capture_output=True, text=True)

    def test_build_and_upload_use_same_environment(self):
        for platform, camera, expected in [
            ("dev", "OV2640", "dev"),
            ("dev", "OV3660", "realhw_ov3660"),
            ("dev", "OV5640", "realhw_ov5640"),
            ("poc", "OV5640", "poc"),
            ("poc", "OV3660", "poc_ov3660"),
        ]:
            with self.subTest(platform=platform, camera=camera):
                self.log.write_text("")
                result = self.invoke(FIRMWARE / "build.sh", "--platform", platform,
                                     "--camera", camera, "--deploy", "--port", str(self.port))
                self.assertEqual(result.returncode, 0, result.stderr)
                calls = self.log.read_text().splitlines()
                self.assertEqual(len(calls), 1)
                self.assertIn(f"-e {expected}", calls[0])
                self.assertIn("--target upload", calls[0])

    def test_wokwi_never_uploads(self):
        result = self.invoke(FIRMWARE / "build.sh", "--platform", "wokwi", "--deploy")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.log.read_text().splitlines()), 1)
        self.assertIn("simulator-only", result.stdout)

    def test_invalid_options_fail_before_build(self):
        for args in [
            ["--platform"], ["--camera"], ["--port"],
            ["--platform", "unknown"],
            ["--platform", "poc", "--camera", "OV2640"],
            ["--platform", "wokwi", "--camera", "OV2640"],
            ["--platform", "poc", "dev"],
        ]:
            with self.subTest(args=args):
                self.assertNotEqual(self.invoke(FIRMWARE / "build.sh", *args).returncode, 0)
                self.assertFalse(self.log.exists())

    def test_entry_points(self):
        for script, args in [
            (ROOT / "build.sh", ["--platform", "poc"]),
            (ROOT / "build.sh", ["esp32-s3", "--platform", "poc"]),
            (FIRMWARE / "deploy.sh", ["--platform", "poc"]),
            (FIRMWARE / "build.sh", ["poc"]),
            (ROOT / "build.sh", ["--platform", "poc", "--camera", "OV3660"]),
        ]:
            with self.subTest(script=script, args=args):
                result = self.invoke(script, *args, "--print-env")
                self.assertEqual(result.returncode, 0, result.stderr)
                expected = "poc_ov3660" if "OV3660" in args else "poc"
                self.assertIn(expected, result.stdout.splitlines())
                self.assertFalse(self.log.exists())

    def test_failed_build_prevents_upload(self):
        self.env["CLI_TEST_FAIL"] = "1"
        result = self.invoke(FIRMWARE / "build.sh", "--platform", "poc",
                             "--deploy", "--port", str(self.port))
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("deployed", result.stdout)

    def test_no_device_skips_upload(self):
        result = self.invoke(FIRMWARE / "build.sh", "--platform", "dev", "--deploy")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("flash skipped", result.stdout)
        self.assertNotIn("--target upload", self.log.read_text())


if __name__ == "__main__":
    unittest.main()
