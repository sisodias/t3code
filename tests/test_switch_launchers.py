"""A switch moves the `t3` command with the app, so agents' CLI never stays on an old build. Fake home only."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "bin" / "t3-switch-launchers"


class SwitchLaunchers(unittest.TestCase):
    def test_the_t3_command_follows_the_new_build(self):
        with tempfile.TemporaryDirectory() as home:
            root = Path(home) / ".local/share/t3code"
            old, new = root / "siso-old", root / "siso-new"
            for build in (old, new):
                build.mkdir(parents=True)
                (build / "T3-Code-Nightly-arm64.AppImage").write_text("")
                (build / "T3-Code-Nightly-arm64.AppImage").chmod(0o755)
            shim = Path(home) / ".t3/bin/t3"
            shim.parent.mkdir(parents=True)
            shim.write_text(f"#!/bin/sh\napp='{old}/T3-Code-Nightly-arm64.AppImage'\nextracted='{old}/squashfs-root'\n")
            original = shim.read_text() + f"# fallback='{root}/legacy/T3-Code.AppImage'\n"
            shim.write_text(original)
            shim.chmod(0o755)
            # No Hyprland signature, so the script's `hyprctl reload` cannot reach the real desktop.
            env = {k: v for k, v in os.environ.items() if k != "HYPRLAND_INSTANCE_SIGNATURE"}
            env.update(HOME=home, PATH="/usr/bin:/bin")
            subprocess.run(["sh", str(SCRIPT), str(new / "T3-Code-Nightly-arm64.AppImage")],
                           env=env, check=True, capture_output=True)
            text = shim.read_text()
            self.assertIn(f"app='{new}/T3-Code-Nightly-arm64.AppImage'", text)
            self.assertIn(f"extracted='{new}/squashfs-root'", text)
            self.assertNotIn(str(old), text)
            self.assertNotIn("/legacy/", text)
            self.assertTrue(os.access(shim, os.X_OK))
            self.assertEqual((shim.parent / "t3.pre-switch").read_text(), original)


if __name__ == "__main__":
    unittest.main()
