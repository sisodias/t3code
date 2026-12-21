"""Catches wrong-host installs and idle checks that miss an incompatible T3 schema."""
import argparse
import json
import importlib.machinery
import importlib.util
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

BIN = Path(__file__).resolve().parents[1] / "bin"


def load(name):
    loader = importlib.machinery.SourceFileLoader(name, str(BIN / name))
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


class Fleet(unittest.TestCase):
    def test_pitt_is_explicit_and_dry_run_never_ships(self):
        mini = load("t3-siso-mini")
        with patch.dict(mini.os.environ, {"T3_SISO_MINI_HOST": "mini-override"}):
            self.assertEqual(mini.target_spec("mini"), ("mini-override", "arm64"))
            self.assertEqual(mini.target_spec("pitt"), ("pitts-macbook-pro", "x64"))
            with self.assertRaises(mini.Stop):
                mini.target_spec("unexpected")
            args = argparse.Namespace(target="pitt", dry_run=True, version="0.1.18-nightly.20261220.6546-siso-123456abcd")
            with patch.object(mini, "run", side_effect=AssertionError("no shell")):
                self.assertEqual(mini.cmd_ship(args), 0)
                args.version = "../other"
                with self.assertRaises(mini.Stop):
                    mini.cmd_ship(args)

    def test_separate_caches_and_wrong_architecture_refusal(self):
        mini = load("t3-siso-mini")
        self.assertNotEqual(mini.build_dir(BIN, "v", "arm64"), mini.build_dir(BIN, "v", "x64"))
        mini.check_machine("arm64", "Darwin", "arm64")
        mini.check_machine("x64", "Darwin", "x86_64")
        for system, machine in [("Darwin", "x86_64"), ("Linux", "arm64")]:
            with self.assertRaises(mini.Stop):
                mini.check_machine("arm64", system, machine)

    def test_wrong_machine_is_detected_before_copy(self):
        mini = load("t3-siso-mini")
        with self.assertRaises(mini.Stop):
            mini.mini_version("../release", "0"*40)
        version = mini.mini_version("v0.1.18-nightly.20261220.6546", "0"*40)
        with tempfile.TemporaryDirectory() as d:
            lane, installs, targets = mini.lane()
            root = Path(d)
            out = mini.build_dir(root, version, "x64")
            out.mkdir(parents=True)
            (out / "build.json").write_text(json.dumps(dict(version=version, arch="x64",
                archive=f"t3-{version}-darwin-x64.unsigned.tar.gz")))
            args = argparse.Namespace(target="pitt", dry_run=False, version=version)
            with patch.object(mini, "lane", return_value=(lane, root, targets)), \
                    patch.object(mini, "Log"), patch.object(mini, "run", return_value="Darwin\narm64\n") as run:
                self.assertEqual(mini.cmd_ship(args), 1)
                self.assertEqual(run.call_count, 1)
                self.assertEqual(run.call_args.args[1], "check Mac")

    def test_both_switch_paths_refuse_missing_visibility_and_preserve_the_database(self):
        mini = load("t3-siso-mini")
        switch = load("t3-switch-when-idle")
        with tempfile.TemporaryDirectory() as d:
            mini.HOME = Path(d)
            home = Path(d) / ".t3"
            db = home / "userdata/statev2.sqlite"
            db.parent.mkdir(parents=True)
            active = lambda: switch.active_runs({"t3home": str(home)})
            with self.assertRaises(sqlite3.Error):
                mini.busy_runs()
            self.assertFalse(db.exists())
            with sqlite3.connect(db) as con:
                con.execute("create table orchestration_v2_projection_runs(run_id,thread_id,status,requested_at)")
                con.execute("create table orchestration_v2_projection_threads(thread_id,title,updated_at)")
                con.commit()
                for inspect in (active, mini.busy_runs):
                    with self.assertRaises(sqlite3.Error):
                        inspect()
                con.execute("alter table orchestration_v2_projection_threads add column project_id")
                con.execute("insert into orchestration_v2_projection_runs values(1,2,'running',0)")
                con.execute("insert into orchestration_v2_projection_runs values(2,3,'queued',1)")
            con.close()
            before = db.read_bytes()
            self.assertEqual(mini.busy_runs(), 2)
            self.assertEqual(len(active()), 2)
            self.assertEqual(db.read_bytes(), before)
