"""The automatic build starts at most once a day, and only with memory to spare. Fakes only."""
import importlib.machinery
import importlib.util
import tempfile
import unittest
from pathlib import Path

BIN = Path(__file__).resolve().parent.parent / "bin"
loader = importlib.machinery.SourceFileLoader("t3_siso_update", str(BIN / "t3-siso-update"))
update = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(update)

PLENTY = 10 * 1024 * 1024


class TriggerGate(unittest.TestCase):
    def test_first_offer_with_memory_builds(self):
        self.assertIsNone(update.trigger_gate({}, 1_000_000, PLENTY))

    def test_second_offer_the_same_day_waits(self):
        self.assertIn("one a day", update.trigger_gate({"last_auto_trigger": 1_000_000}, 1_000_000 + 3600, PLENTY))

    def test_offer_a_day_later_builds(self):
        self.assertIsNone(update.trigger_gate({"last_auto_trigger": 1_000_000}, 1_000_000 + 24 * 3600, PLENTY))

    def test_short_on_memory_waits(self):
        self.assertIn("memory", update.trigger_gate({}, 1_000_000, 2 * 1024 * 1024))

    def test_headroom_counts_available_memory_and_free_swap(self):
        with tempfile.NamedTemporaryFile("w", suffix="meminfo") as f:
            f.write("MemTotal: 16000000 kB\nMemAvailable: 4000000 kB\nSwapFree: 600000 kB\nHugePages_Total: 0\n")
            f.flush()
            self.assertEqual(update.mem_headroom_kib(f.name), 4_600_000)


if __name__ == "__main__":
    unittest.main()
