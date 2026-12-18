"""A build that is migrating the database is waited for, not rolled back at 120 s. Fakes only."""
import importlib.machinery
import importlib.util
import unittest
from pathlib import Path
from unittest import mock

BIN = Path(__file__).resolve().parent.parent / "bin"
loader = importlib.machinery.SourceFileLoader("t3_switch_when_idle", str(BIN / "t3-switch-when-idle"))
switcher = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(switcher)


def wait(healthy_at, migrating_until):
    """Server healthy from second healthy_at; reports a migration until migrating_until. Returns (ok, elapsed)."""
    clock = [0.0]
    cfg = {**switcher.LIVE, "health_s": 120, "migrate_s": 6 * 3600}
    health = lambda _cfg, _which: (clock[0] >= healthy_at, "summary", True)
    step = lambda _port: {"current": 1, "total": 23, "long": True} if clock[0] < migrating_until else None
    with mock.patch.object(switcher, "health", health), mock.patch.object(switcher, "server_migration", step), \
            mock.patch.object(switcher.time, "monotonic", lambda: clock[0]), \
            mock.patch.object(switcher.time, "sleep", lambda s: clock.__setitem__(0, clock[0] + s)):
        ok, elapsed, _ = switcher.wait_healthy(cfg, lambda *a: None, "new", 0.0)
    return ok, elapsed


class SwitchMigrating(unittest.TestCase):
    def test_a_long_migration_is_waited_for(self):
        ok, elapsed = wait(healthy_at=3000, migrating_until=2990)
        self.assertTrue(ok)
        self.assertGreaterEqual(elapsed, 3000)

    def test_no_migration_still_fails_at_120_s(self):
        self.assertEqual(wait(healthy_at=10**9, migrating_until=0), (False, 120.0))

    def test_a_migration_that_outlasts_the_cap_fails(self):
        ok, elapsed = wait(healthy_at=10**9, migrating_until=10**9)
        self.assertFalse(ok)
        self.assertGreaterEqual(elapsed, 6 * 3600)


if __name__ == "__main__":
    unittest.main()
