"""t3-siso-mini never updates the Mac mini while a turn runs, and a newer build supersedes a waiting one."""
import importlib.machinery
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest import mock

BIN = Path(__file__).resolve().parent.parent / "bin"


def load(name):
    loader = importlib.machinery.SourceFileLoader(name.replace("-", "_"), str(BIN / name))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


mini = load("t3-siso-mini")


class Clock:
    def __init__(self):
        self.now = 1000.0

    def time(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class WaitForQuiet(unittest.TestCase):
    def wait(self, busy, wanted="V", max_wait_s=3600):
        clock = Clock()
        counts = iter(busy)
        logged = []
        with mock.patch.object(mini, "busy_runs", lambda: next(counts)), \
                mock.patch.object(mini, "wanted", lambda: wanted), \
                mock.patch.object(mini.time, "time", clock.time), \
                mock.patch.object(mini.time, "sleep", clock.sleep):
            mini.wait_for_quiet(lambda step, message: logged.append((step, message)), "V", max_wait_s)
        return clock.now - 1000.0, logged

    def test_needs_90_s_in_a_row_with_no_running_turn(self):
        # busy, quiet, busy again (the quiet streak resets), then quiet for good
        elapsed, logged = self.wait([2, 0, 0, 1] + [0] * 20)
        self.assertEqual(logged[-1][0], "idle")
        self.assertGreaterEqual(elapsed, 4 * mini.POLL_S + mini.QUIET_S - mini.POLL_S)

    def test_never_idle_gives_up_without_updating(self):
        with self.assertRaises(mini.Stop) as stop:
            self.wait([3] * 10000, max_wait_s=600)
        self.assertIn("gave up", str(stop.exception))

    def test_a_newer_ship_supersedes_a_waiting_apply(self):
        with self.assertRaises(mini.Stop) as stop:
            self.wait([1] * 10, wanted="W")
        self.assertIn("superseded by W", str(stop.exception))


class Apply(unittest.TestCase):
    def test_busy_mini_is_never_updated(self):
        """Even past sign-and-pack, a mini that never goes quiet ends with no `t3 update` call."""
        home = Path(tempfile.mkdtemp())
        (home / mini.MINI_DIR / "V").mkdir(parents=True)
        calls = []
        clock = Clock()
        args = mini.argparse.Namespace(version="V", max_wait_h=1)
        with mock.patch.object(mini, "HOME", home), mock.patch.object(mini, "STATE", home / "state"), \
                mock.patch.object(mini, "service_versions", lambda: {"OLD"}), \
                mock.patch.object(mini, "sign_and_pack", lambda log, version, src: src / "mirror"), \
                mock.patch.object(mini, "busy_runs", lambda: 4), \
                mock.patch.object(mini, "wanted", lambda: "V"), \
                mock.patch.object(mini.time, "time", clock.time), \
                mock.patch.object(mini.time, "sleep", clock.sleep), \
                mock.patch.object(mini.subprocess, "run", lambda *a, **k: calls.append(a) or None):
            code = mini.cmd_apply(args)
        self.assertEqual(code, 1)
        self.assertEqual(calls, [])
        status = mini.json.loads((home / "state/status.json").read_text())
        self.assertEqual(status["outcome"], "stopped")

    def test_version_names_the_build_commit(self):
        self.assertEqual(mini.mini_version("v0.1.17-nightly.20261212.6133", "d4838da9520e" + "0" * 28),
                         "0.1.17-nightly.20261212.6133-siso-d4838da952")


if __name__ == "__main__":
    unittest.main()
