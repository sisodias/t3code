"""Reversible patch_broke auto-rebase tests using real temporary git repos (no network or active refs)."""
import importlib.machinery
import importlib.util
import io
import json
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

BIN = Path(__file__).resolve().parent.parent / "bin"


def load_update():
    loader = importlib.machinery.SourceFileLoader("t3_siso_update_ar", str(BIN / "t3-siso-update"))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def git(cwd, *args, check=True, env=None):
    base_env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "Test",
        "GIT_AUTHOR_EMAIL": "test@example.com",
        "GIT_COMMITTER_NAME": "Test",
        "GIT_COMMITTER_EMAIL": "test@example.com",
        "GIT_AUTHOR_DATE": "2026-12-20T00:00:00Z",
        "GIT_COMMITTER_DATE": "2026-12-20T00:00:00Z",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1",
    }
    if env:
        base_env.update(env)
    done = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, env=base_env)
    if check and done.returncode != 0:
        raise AssertionError(f"git {' '.join(args)} failed: {done.stderr or done.stdout}")
    return done.stdout.strip()


def commit_file(repo, path, content, message):
    target = repo / path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content)
    git(repo, "add", path)
    git(repo, "commit", "-m", message)
    return git(repo, "rev-parse", "HEAD")


class PatchBrokeAutoRebase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="t3-ar-test-"))
        self.lane = self.tmp / "lane"
        self.state = self.tmp / "state"
        self.lane.mkdir()
        self.state.mkdir()
        git(self.lane, "init", "-b", "main")
        commit_file(self.lane, "package.json", '{"name":"t3","version":"0.1.18"}\n', "base")
        commit_file(self.lane, "updater.ts", "export const v = 1;\n", "base updater")
        commit_file(self.lane, "other.ts", "export const o = 1;\n", "base other")
        self.base = git(self.lane, "rev-parse", "HEAD")

        # Patch A (conflicts on updater.ts against new nightly)
        git(self.lane, "checkout", "-q", "-b", "origin-a", self.base)
        self.patch_a = commit_file(self.lane, "updater.ts", "export const v = 'siso';\n", "patch a")
        git(self.lane, "update-ref", "refs/remotes/origin/siso/a", self.patch_a)

        # Patch B (stacks on A)
        git(self.lane, "checkout", "-q", "-b", "origin-b", self.patch_a)
        self.patch_b = commit_file(self.lane, "stacked.ts", "export const s = 1;\n", "patch b")
        git(self.lane, "update-ref", "refs/remotes/origin/siso/b", self.patch_b)

        # Patch C (independent, rebases cleanly)
        git(self.lane, "checkout", "-q", "-b", "origin-c", self.base)
        self.patch_c = commit_file(self.lane, "clean.ts", "export const c = 1;\n", "patch c")
        git(self.lane, "update-ref", "refs/remotes/origin/siso/c", self.patch_c)

        # New nightly modifies updater.ts (conflicting with A)
        git(self.lane, "checkout", "-q", "-b", "nightly-new", self.base)
        self.nightly_sha = commit_file(self.lane, "updater.ts", "export const v = 2;\n", "upstream updater")
        self.nightly_tag = "v0.1.18-nightly.20261220.6546"
        git(self.lane, "tag", self.nightly_tag, self.nightly_sha)

        # Reviewed candidate branch resolving A, B, and C onto nightly-new
        git(self.lane, "checkout", "-q", "-b", "cand-a", self.nightly_sha)
        self.cand_a = commit_file(self.lane, "updater.ts", "export const v = 'siso-2';\n", "port a")
        git(self.lane, "checkout", "-q", "-b", "cand-b", self.cand_a)
        self.cand_b = commit_file(self.lane, "stacked.ts", "export const s = 1;\n", "port b")
        git(self.lane, "checkout", "-q", "-b", "cand-c", self.nightly_sha)
        self.cand_c = commit_file(self.lane, "clean.ts", "export const c = 1;\n", "port c")

        git(self.lane, "checkout", "-q", "-b", "cand-build", self.nightly_sha)
        git(self.lane, "merge", "--no-ff", "-m", f"siso: merge a (siso/a {self.cand_a[:10]}) into {self.nightly_tag}", "cand-a")
        git(self.lane, "merge", "--no-ff", "-m", f"siso: merge b (siso/b {self.cand_b[:10]}) into {self.nightly_tag}", "cand-b")
        git(self.lane, "merge", "--no-ff", "-m", f"siso: merge c (siso/c {self.cand_c[:10]}) into {self.nightly_tag}", "cand-c")
        self.cand_ref = "refs/remotes/origin/candidate/reviewed"
        self.cand_sha = git(self.lane, "rev-parse", "HEAD")
        git(self.lane, "update-ref", self.cand_ref, self.cand_sha)
        self.cand_tree = git(self.lane, "rev-parse", f"{self.cand_sha}^{{tree}}")

        git(self.lane, "checkout", "-q", "--detach", self.base)

        self.mod = load_update()
        self.stack = {
            "fork": {"remote": "origin", "build_branch": "siso/build", "build_tag_prefix": "siso/"},
            "upstream": {"remote": "upstream", "nightly_tag": "v*-nightly.*"},
            "measured_files": [],
            "patches": [
                {"name": "a", "branch": "siso/a", "base": "upstream"},
                {"name": "b", "branch": "siso/b", "base": "a"},
                {"name": "c", "branch": "siso/c", "base": "upstream"},
            ],
        }
        self.patches = [
            {"name": "a", "branch": "siso/a", "base": "upstream", "source": self.patch_a, "fork_tip": self.patch_a},
            {"name": "b", "branch": "siso/b", "base": "a", "source": self.patch_b, "fork_tip": self.patch_b},
            {"name": "c", "branch": "siso/c", "base": "upstream", "source": self.patch_c, "fork_tip": self.patch_c},
        ]

    def tearDown(self):
        subprocess.run(["rm", "-rf", str(self.tmp)], check=False)

    def _run_auto(self, candidate_ref=None, allow_rerere=False, prefer_candidate=False):
        with mock.patch.multiple(self.mod, LANE=self.lane, STATE=self.state, STACK=self.stack):
            self.mod.GIT_CONFIG = [
                "-c", "rerere.enabled=true", "-c", "rerere.autoUpdate=true",
                "-c", f"core.attributesFile={self.state / 'measured.gitattributes'}",
                "-c", "user.name=Test", "-c", "user.email=test@example.com",
            ]
            self.mod.write_attributes()
            return self.mod.auto_rebase_stack(
                self.nightly_tag, self.nightly_sha,
                [dict(p) for p in self.patches],
                lambda *a: None,
                candidate_ref=candidate_ref,
                allow_rerere=allow_rerere,
                prefer_candidate=prefer_candidate,
            )

    def test_audits_full_stack_without_modifying_active_refs(self):
        report = self._run_auto(candidate_ref=None)
        self.assertEqual(report["outcome"], "patch_broke")
        self.assertFalse(report["active_refs_modified"])
        by_name = {p["name"]: p for p in report["patches"]}
        self.assertEqual(by_name["a"]["status"], "broke")
        self.assertEqual(by_name["a"]["conflicting_files"], ["updater.ts"])
        self.assertEqual(by_name["b"]["status"], "blocked_by_base")
        self.assertEqual(by_name["c"]["status"], "ok")
        self.assertIsNone(report["promote_command"])
        # Active remote-tracking refs remain untouched.
        self.assertEqual(git(self.lane, "rev-parse", "refs/remotes/origin/siso/a"), self.patch_a)
        self.assertEqual(git(self.lane, "rev-parse", "refs/remotes/origin/siso/b"), self.patch_b)
        self.assertEqual(git(self.lane, "rev-parse", "refs/remotes/origin/siso/c"), self.patch_c)

    def test_recovers_via_candidate_ref_and_matches_tree_reversibly(self):
        report = self._run_auto(candidate_ref=self.cand_ref)
        self.assertEqual(report["outcome"], "ok")
        self.assertTrue(report["tree_matches_candidate"])
        self.assertEqual(report["trial_build_tree"], self.cand_tree)
        self.assertIn("--use a=", report["promote_command"])
        self.assertIn("--no-push --no-switch", report["promote_command"])
        # Active refs untouched.
        self.assertEqual(git(self.lane, "rev-parse", "refs/remotes/origin/siso/a"), self.patch_a)
        # Rollback deletes every staged ref cleanly.
        for cmd in report["rollback"]:
            parts = cmd.split()
            self.assertEqual(parts[:3], ["git", "update-ref", "-d"])
            git(self.lane, *parts[1:])
        self.assertEqual(git(self.lane, "for-each-ref", "refs/heads/siso-update/auto/"), "")

    def test_rejects_candidate_tip_not_based_on_nightly(self):
        bad_cand = "refs/remotes/origin/candidate/stale"
        git(self.lane, "checkout", "-q", "-b", "stale-build", self.base)
        git(self.lane, "merge", "--no-ff", "-m", f"siso: merge a (siso/a {self.patch_a[:10]}) into old", self.patch_a)
        git(self.lane, "update-ref", bad_cand, git(self.lane, "rev-parse", "HEAD"))
        report = self._run_auto(candidate_ref=bad_cand)
        self.assertEqual(report["outcome"], "patch_broke")
        by_name = {p["name"]: p for p in report["patches"]}
        self.assertEqual(by_name["a"]["status"], "broke")
        self.assertIn("not based on", by_name["a"]["reason"])

    def test_prefer_candidate_preserves_reviewed_clean_rebase_fixes(self):
        # Add a reviewed fix on cand-c even though origin-c rebases cleanly.
        git(self.lane, "checkout", "-q", "cand-c")
        reviewed_c = commit_file(self.lane, "clean.ts", "export const c = 2;\n", "reviewed fix c")
        git(self.lane, "checkout", "-q", "-B", "cand-build", self.nightly_sha)
        git(self.lane, "merge", "--no-ff", "-m", f"siso: merge a (siso/a {self.cand_a[:10]}) into {self.nightly_tag}", "cand-a")
        git(self.lane, "merge", "--no-ff", "-m", f"siso: merge b (siso/b {self.cand_b[:10]}) into {self.nightly_tag}", "cand-b")
        git(self.lane, "merge", "--no-ff", "-m", f"siso: merge c (siso/c {reviewed_c[:10]}) into {self.nightly_tag}", "cand-c")
        reviewed_ref = "refs/remotes/origin/candidate/reviewed-fixes"
        git(self.lane, "update-ref", reviewed_ref, git(self.lane, "rev-parse", "HEAD"))
        reviewed_tree = git(self.lane, "rev-parse", "HEAD^{tree}")

        without_prefer = self._run_auto(candidate_ref=reviewed_ref, prefer_candidate=False)
        self.assertFalse(without_prefer["tree_matches_candidate"])
        c_entry = next(p for p in without_prefer["patches"] if p["name"] == "c")
        self.assertTrue(c_entry.get("candidate_differs"))
        self.assertEqual(c_entry.get("candidate_tip"), reviewed_c)

        with_prefer = self._run_auto(candidate_ref=reviewed_ref, prefer_candidate=True)
        self.assertEqual(with_prefer["outcome"], "ok")
        self.assertTrue(with_prefer["tree_matches_candidate"])
        self.assertEqual(with_prefer["trial_build_tree"], reviewed_tree)

    def test_cli_auto_rebase_writes_report_and_respects_require_tree_match(self):
        report_path = self.state / "custom-report.json"
        args = SimpleNamespace(
            nightly=self.nightly_tag,
            candidate_ref=self.cand_ref,
            allow_rerere=False,
            prefer_candidate=False,
            no_fetch=True,
            report=str(report_path),
            use=[],
            require_tree_match=True,
        )
        out_buf = io.StringIO()
        with mock.patch.multiple(self.mod, LANE=self.lane, STATE=self.state, STACK=self.stack):
            self.mod.GIT_CONFIG = [
                "-c", "rerere.enabled=true", "-c", "rerere.autoUpdate=true",
                "-c", f"core.attributesFile={self.state / 'measured.gitattributes'}",
                "-c", "user.name=Test", "-c", "user.email=test@example.com",
            ]
            with redirect_stdout(out_buf):
                code = self.mod.cmd_auto_rebase(args)
        self.assertEqual(code, 0)
        saved = json.loads(report_path.read_text())
        self.assertEqual(saved["outcome"], "ok")
        self.assertTrue(saved["tree_matches_candidate"])
        self.assertFalse(saved["active_refs_modified"])


if __name__ == "__main__":
    unittest.main()
