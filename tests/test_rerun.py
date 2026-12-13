"""A repeat t3-siso-update run on a build it already shipped ends quietly. Fakes only: no systemd, network or push."""
import importlib.machinery
import importlib.util
import io
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

BIN = Path(__file__).resolve().parent.parent / "bin"


def load(name):
    loader = importlib.machinery.SourceFileLoader(name.replace("-", "_"), str(BIN / name))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


update = load("t3-siso-update")
switcher = load("t3-switch-when-idle")

BUILD = "6bea336afe70" + "0" * 28
OTHER = "ab97d08ef636" + "0" * 28


def done(code=0, stdout="", stderr=""):
    return subprocess.CompletedProcess([], code, stdout, stderr)


class FakeGit:
    """git: every push of a tag is rejected; ls-remote answers with `fork_tag`."""

    def __init__(self, fork_tag):
        self.fork_tag = fork_tag
        self.calls = []

    def __call__(self, *args, check=True, log=None, quiet=False, env=None):
        self.calls.append(args)
        if args[0] == "push" and "refs/tags/" in args[-1]:
            return done(1, stderr="! [rejected] (already exists)")
        if args[0] == "ls-remote":
            if self.fork_tag and args[-1].endswith("^{}"):
                return done(0, f"{self.fork_tag}\t{args[-1]}\n")
            return done(0, "")
        return done(0)


class Push(unittest.TestCase):
    def push(self, fork_tag):
        with mock.patch.object(update, "git", FakeGit(fork_tag)), mock.patch.object(update, "remote_tip", lambda b: None):
            return update.push("v0.1.14-nightly.20261202.5611", "n" * 40, BUILD, "0.1.14-nightly.20261202.5611",
                               [], [], lambda *a: None)

    def test_tag_on_fork_at_same_commit_is_not_a_failure(self):
        _, failures = self.push(BUILD)
        self.assertEqual(failures, [])

    def test_tag_on_fork_at_another_commit_is_a_failure(self):
        _, failures = self.push(OTHER)
        self.assertEqual(len(failures), 1)
        self.assertTrue(failures[0].startswith("refs/tags/"))


class Arm(unittest.TestCase):
    ARMED = "/home/x/.local/share/t3code/siso-0.1.14-nightly.20261202.5611-6bea336afe70/T3-Code-Nightly-arm64.AppImage"

    def arm(self, to):
        calls = []

        def run(argv, **kw):
            calls.append(argv)
            if argv[:3] == ["systemctl", "--user", "is-active"]:
                return done(0)
            if argv[:3] == ["systemctl", "--user", "show"]:
                return done(0, f"ExecStart={{ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 t3-switch-when-idle run "
                               f"--to {self.ARMED} --sha256 abc --max-busy 0 ; status=0/0 }}\n")
            raise AssertionError(f"unexpected call {argv}")

        args = SimpleNamespace(to=to, sha256=None, rollback_to=None, rollback_sha256=None, max_busy=0, wake=None)
        out = io.StringIO()
        with mock.patch.object(switcher.subprocess, "run", run), redirect_stdout(out):
            try:
                code = switcher.cmd_arm(args)
            except SystemExit as exit_:
                code = exit_.code
        self.assertFalse(any(c[0] == "systemd-run" for c in calls))
        return code, out.getvalue()

    def test_same_build_exits_0_with_marker(self):
        code, said = self.arm(self.ARMED)
        self.assertEqual(code, 0)
        self.assertIn(switcher.ALREADY_ARMED, said)
        self.assertEqual(switcher.ALREADY_ARMED, update.ALREADY_ARMED)

    def test_different_build_still_fails(self):
        code, said = self.arm(self.ARMED.replace("5611-6bea336afe70", "5597-ab97d08ef636"))
        self.assertIsInstance(code, str)
        self.assertIn("is already armed", code)
        self.assertNotIn(switcher.ALREADY_ARMED, said)


class Run(unittest.TestCase):
    def run_once(self, arm_result, push_failures=(), mini=None):
        tmp = Path(tempfile.mkdtemp())
        sent = []
        self.calls = []
        mini_results = list(mini or [])
        image = tmp / "T3-Code-Nightly-arm64.AppImage"

        def run(argv, **kw):
            if argv[0] == "ldconfig":
                return done(0, "\tlibcrypt.so.1 (libc6,AArch64) => /usr/lib/libcrypt.so.1\n")
            self.calls.append(argv)
            if argv[0] == sys.executable and argv[1].endswith("t3-siso-mini"):
                return mini_results.pop(0)
            if argv[0] == sys.executable and "arm" in argv:
                return arm_result
            raise AssertionError(f"unexpected call {argv}")

        args = SimpleNamespace(offered="0.1.14-nightly.20261202.5611", no_push=False, no_switch=False, nightly=None,
                               use=[], force=False, wake=None, no_mini=mini is None)
        patches = [{"name": "updates", "source": "s" * 40}]
        with mock.patch.multiple(
            update, STATE=tmp / "state", LANE=tmp, git=lambda *a, **k: done(0), out=lambda *a: "0",
            newest_nightly=lambda: "v0.1.14-nightly.20261202.5611",
            plan=lambda nightly, log, use: ("n" * 40, patches, "key"),
            rebase_stack=lambda *a: patches, merge_build=lambda *a: BUILD,
            existing_build=lambda version, commit: (image, "d" * 64),
            push=lambda *a: ("siso-build/x", list(push_failures)),
            running_appimage=lambda: None, notify=lambda message, log, thread=None: sent.append(message),
        ), mock.patch.object(update.subprocess, "run", run), redirect_stdout(io.StringIO()):
            code = update.cmd_run(args)
        return code, sent

    def test_repeat_run_sends_no_notification(self):
        code, sent = self.run_once(done(0, f"t3-switch-noqueue is {update.ALREADY_ARMED}: /x\n"))
        self.assertEqual(code, 0)
        self.assertEqual(sent, [])

    def test_real_switch_failure_still_notifies(self):
        code, sent = self.run_once(done(1, "", "t3-switch-noqueue is already armed: systemctl --user status t3-switch-noqueue"))
        self.assertEqual(code, update.EXIT["switch_failed"])
        self.assertEqual(len(sent), 1)
        self.assertIn("T3 SISO update stopped", sent[0])

    def test_first_arm_still_notifies(self):
        code, sent = self.run_once(done(0, ""))
        self.assertEqual(code, 0)
        self.assertEqual(len(sent), 1)

    def test_repeat_with_push_failure_still_notifies(self):
        code, sent = self.run_once(done(0, f"x {update.ALREADY_ARMED}"), push_failures=["refs/tags/x:refs/tags/x"])
        self.assertEqual(code, 0)
        self.assertEqual(len(sent), 1)

    def test_arm_waits_strictly_for_no_running_turn(self):
        self.run_once(done(0, ""))
        arm = next(argv for argv in self.calls if "arm" in argv)
        self.assertIn("--strict", arm)

    def test_mini_is_built_then_shipped_and_reported(self):
        code, sent = self.run_once(done(0, ""), mini=[done(0, "/x.tar.gz"), done(0, "shipped")])
        self.assertEqual(code, 0)
        mini = [argv[2] for argv in self.calls if argv[1].endswith("t3-siso-mini")]
        self.assertEqual(mini, ["build", "ship"])
        self.assertIn("Mac mini switches to", sent[0])

    def test_mini_failure_never_fails_the_laptop_build(self):
        code, sent = self.run_once(done(0, ""), mini=[done(1, "", "boom")])
        self.assertEqual(code, 0)
        self.assertIn("Mac mini build failed", sent[0])


if __name__ == "__main__":
    unittest.main()
