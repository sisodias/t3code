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


class GeneratedTheme(unittest.TestCase):
    """Real Git index and filesystem. Fake the install, renderer and AppImage only."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.state = root / "state"
        self.state.mkdir()
        self.lane = root / "lane"
        self.lane.mkdir()
        self.patch = mock.patch.multiple(update, STATE=self.state, LANE=self.lane)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        update.git("init", "-q")
        self.css = self.lane / update.MOBILE_CSS
        self.css.parent.mkdir(parents=True)
        self.css.write_bytes(b"tracked\n")
        self.other = self.lane / "other"
        self.other.write_bytes(b"untouched")
        renderer = self.lane / update.THEME_RENDERER
        renderer.parent.mkdir()
        renderer.write_text("export const renderUniwindThemesCSS = () => 'generated\\n';\n")
        update.git("add", "--", update.MOBILE_CSS, update.THEME_RENDERER, "other")
        update.git("commit", "-qm", "fixture")
        self.commit = update.out("rev-parse", "HEAD")
        fake = root / "pnpm.py"
        fake.write_text("import sys\nassert 'renderUniwindThemesCSS' in sys.argv[-1]\nprint('generated')\n")
        self.pnpm = [sys.executable, str(fake)]

    def build(self, generate):
        with mock.patch.object(update, "run_checks", side_effect=lambda *_: generate()), \
                mock.patch.object(update, "build_appimage", return_value=("image", "digest")):
            return update.checked_build("version", self.commit, [], lambda *a: None, self.pnpm)

    def test_only_new_exact_output_restored_with_a_recovery_copy(self):
        self.assertEqual(self.build(lambda: self.css.write_bytes(b"generated\n")), ("image", "digest"))
        self.assertEqual(self.css.read_bytes(), b"tracked\n")
        self.assertEqual(update.tracked_changes(), "")
        self.assertEqual([f.read_bytes() for f in self.state.rglob(self.css.name)], [b"generated\n"])

    def test_failed_checks_do_not_poison_the_next_build_or_hide_the_failure(self):
        def fail():
            self.css.write_bytes(b"generated\n")
            raise update.Stop("test_failed", "original failure")
        with self.assertRaisesRegex(update.Stop, "original failure"):
            self.build(fail)
        self.assertEqual(update.tracked_changes(), "")

    def test_preexisting_generated_content_never_touched(self):
        self.css.write_bytes(b"generated\n")
        with self.assertRaises(update.Stop):
            self.build(lambda: self.fail("must not start"))
        self.assertEqual(self.css.read_bytes(), b"generated\n")
        self.assertFalse(list(self.state.iterdir()))

    def test_manual_change_mixed_change_and_staging_preserved(self):
        self.build(lambda: self.css.write_bytes(b"generated\n/* edit */\n"))
        self.assertEqual(self.css.read_bytes(), b"generated\n/* edit */\n")
        self.css.write_bytes(b"tracked\n")
        def mixed():
            self.css.write_bytes(b"generated\n")
            self.other.write_bytes(b"edit")
        self.build(mixed)
        self.assertEqual(self.css.read_bytes(), b"generated\n")
        self.assertEqual(self.other.read_bytes(), b"edit")
        self.css.write_bytes(b"tracked\n")
        self.other.write_bytes(b"untouched")
        def stage():
            self.css.write_bytes(b"generated\n")
            update.git("add", "--", update.MOBILE_CSS)
        self.build(stage)
        self.assertEqual(update.out("show", ":" + update.MOBILE_CSS), "generated")
        self.assertFalse(list(self.state.iterdir()))

    def test_new_symlink_cannot_turn_editor_file_into_output(self):
        outside = self.state / "outside"
        outside.write_bytes(b"generated\n")
        def replace():
            self.css.unlink()
            self.css.symlink_to(outside)
        self.build(replace)
        self.assertTrue(self.css.is_symlink())
        self.assertEqual(outside.read_bytes(), b"generated\n")

    def test_concurrent_edit_wins_over_checkout(self):
        git = update.git
        def edit(*args, **kwargs):
            if args[0] == "checkout-index":
                self.css.write_bytes(b"concurrent edit")
            return git(*args, **kwargs)
        with mock.patch.object(update, "git", side_effect=edit):
            self.build(lambda: self.css.write_bytes(b"generated\n"))
        self.assertEqual(self.css.read_bytes(), b"concurrent edit")

    def test_missing_renderer_never_authorizes_cleanup(self):
        self.pnpm = [str(self.state / "missing")]
        self.build(lambda: self.css.write_bytes(b"generated\n"))
        self.assertEqual(self.css.read_bytes(), b"generated\n")

    def test_dirty_preflight_does_not_abort_someone_elses_merge(self):
        self.css.write_bytes(b"edit")
        marker = self.lane / ".git/MERGE_HEAD"
        marker.write_text(self.commit + "\n")
        args = SimpleNamespace(offered=None, no_push=True, no_switch=True, wake=None)
        with mock.patch.object(update, "notify"), redirect_stdout(io.StringIO()):
            self.assertEqual(update.cmd_run(args), update.EXIT["setup_failed"])
        self.assertEqual(self.css.read_bytes(), b"edit")
        self.assertTrue(marker.exists())


class Run(unittest.TestCase):
    def run_once(self, arm_result, push_failures=()):
        tmp = Path(tempfile.mkdtemp())
        sent = []
        image = tmp / "T3-Code-Nightly-arm64.AppImage"

        def run(argv, **kw):
            if argv[0] == "ldconfig":
                return done(0, "\tlibcrypt.so.1 (libc6,AArch64) => /usr/lib/libcrypt.so.1\n")
            if argv[0] == sys.executable and "arm" in argv:
                return arm_result
            raise AssertionError(f"unexpected call {argv}")

        args = SimpleNamespace(offered="0.1.14-nightly.20261202.5611", no_push=False, no_switch=False, nightly=None,
                               use=[], force=False, wake=None)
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


if __name__ == "__main__":
    unittest.main()
