"""The switch lands on a busy machine: after the patience it takes a moment as quiet as the quietest seen. Fakes only."""
import importlib.machinery
import importlib.util
import unittest
from pathlib import Path
from unittest import mock

BIN = Path(__file__).resolve().parent.parent / "bin"
loader = importlib.machinery.SourceFileLoader("t3_switch_when_idle", str(BIN / "t3-switch-when-idle"))
switcher = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(switcher)


def wait(busy_at, strict=False, max_busy=0):
    """busy_at(t) -> runs mid-turn at second t. Returns (switch time, busy then) or None on give-up."""
    clock = [0.0]
    cfg = {**switcher.LIVE, "quiet_s": 90, "max_busy": max_busy, "patience_s": 3600, "strict": strict,
           "give_up_s": 6 * 3600, "poll_s": 5, "arming_thread": None}
    runs = lambda _cfg: [(f"run{i}", f"thread{i}", "running", "", "t") for i in range(busy_at(clock[0]))]
    sleep = lambda s: clock.__setitem__(0, clock[0] + s)
    with mock.patch.object(switcher, "active_runs", runs), \
            mock.patch.object(switcher.time, "monotonic", lambda: clock[0]), \
            mock.patch.object(switcher.time, "sleep", sleep):
        return switcher.wait_idle(cfg, lambda *a: None, lambda waited: (clock[0], busy_at(clock[0])))


class SwitchWait(unittest.TestCase):
    def test_idle_machine_switches_after_90_s(self):
        self.assertEqual(wait(lambda t: 0), (90.0, 0))

    def test_busy_team_switches_at_the_quietest_moment_after_an_hour(self):
        # 6 busy, except 2 busy for 2 min at 20 min and again from 90 min.
        busy = lambda t: 2 if 1200 <= t < 1320 or t >= 5400 else 6
        when, cut = wait(busy)
        self.assertEqual(cut, 2)
        self.assertEqual(when, 5490.0)

    def test_a_dip_shorter_than_90_s_does_not_set_the_bar(self):
        busy = lambda t: 1 if 1200 <= t < 1230 else 5
        self.assertEqual(wait(busy), (3690.0, 5))

    def test_strict_never_relaxes(self):
        self.assertIsNone(wait(lambda t: 2, strict=True))


if __name__ == "__main__":
    unittest.main()
