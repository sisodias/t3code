import json
import runpy
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

tool = runpy.run_path(str(Path(__file__).resolve().parents[1] / "bin/t3-auto-groups"))
step = tool["step"]
destination = tool["destination"]
TABLE = tool["TABLE"]
NOW = 1800000000
START = "2027-01-15T08:00:00.000Z"  # 1800000000 UTC


class Grouping(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.path = root / "cursor.json"
        self.cfg = {
            "database": str(root / "db.sqlite"),
            "start": START,
            "projects": {"s": "siso", "h": "halo", "e": "eric", "p": "personal"},
            "groups": {k: {"id": k, "name": k} for k in ("siso", "halo", "eric", "personal")},
        }
        self.db = sqlite3.connect(self.cfg["database"])
        self.addCleanup(self.db.close)
        self.db.execute(f"""CREATE TABLE {TABLE}
        (thread_id TEXT UNIQUE,project_id TEXT,title TEXT,created_at TEXT,
        archived_at TEXT,deleted_at TEXT,payload_json TEXT,updated_at TEXT)""")
        self.writes = []

    def add(self, id, project="s", title="Topic", created=START, archived=None, deleted=None, **metadata):
        data = {"createdBy": "user", "creationSource": "web", **metadata}
        self.db.execute(f"INSERT INTO {TABLE} VALUES (?,?,?,?,?,?,?,?)",
                        (id, project, title, created, archived, deleted, json.dumps(data), created))
        self.db.commit()

    def change(self, id, key, value):
        self.db.execute(f"UPDATE {TABLE} SET {key}=? WHERE thread_id=?", (value, id))
        self.db.commit()

    def scan(self, seconds=20):
        def write(config, jobs):
            self.writes.extend((j["threadId"], j["group"]["id"]) for j in jobs)
            return [j["threadId"] for j in jobs]
        return step(self.cfg, self.path, NOW + seconds, write)

    def use_flat_history(self):
        self.cfg["sidebarOrder"] = ["siso", "halo", "eric", "personal"]

    def sidebar(self, **state):
        return tool["sidebar_jobs"](self.db, self.cfg, state)

    def test_settle_is_flat_and_reopen_restores_exact_group_after_restart(self):
        self.use_flat_history()
        self.add("old", "e", title="Ambiguous", created="2026-01-01T00:00:00Z",
                 group={"id": "eric"}, settledOverride="settled")
        submit = Mock(return_value=["old"])
        step(self.cfg, self.path, NOW, submit)
        self.assertEqual(submit.call_args.args[1][0]["action"], "flatten")
        self.change("old", "payload_json", '{"settledOverride":"settled"}')
        self.assertEqual(self.scan(), 0)
        self.assertEqual(json.loads(self.path.read_text())["settledGroups"], {"old": "eric"})
        self.change("old", "payload_json", '{"settledOverride":"active"}')
        self.scan()
        self.assertEqual(self.writes, [("old", "eric")])
        self.assertEqual(self.scan(40), 0)
        self.assertEqual(json.loads(self.path.read_text())["settledGroups"], {})

    def test_retired_settled_group_key_falls_back_to_project_group(self):
        self.use_flat_history()
        self.add("legacy", "s", title="Bedrock work", created="2026-01-01T00:00:00Z")
        parked, jobs = self.sidebar(settledGroups={"legacy": "bedrock"})
        self.assertEqual(parked, {"legacy": "siso"})
        self.assertEqual([(j["action"], j["threadId"], j["group"]["id"]) for j in jobs],
                         [("restore", "legacy", "siso")])

    def test_ungroup_retry_and_manual_move_are_safe(self):
        self.use_flat_history()
        self.add("old", group={"id": "personal"}, settledOverride="settled")
        with self.assertRaises(OSError):
            step(self.cfg, self.path, NOW, Mock(side_effect=OSError))
        self.assertEqual(json.loads(self.path.read_text())["settledGroups"], {"old": "personal"})
        self.change("old", "payload_json", '{"group":{"id":"private"}}')
        self.assertEqual(self.scan(), 0)
        self.assertEqual(json.loads(self.path.read_text())["settledGroups"], {})

    def test_keep_unmanaged_and_nested_threads_untouched(self):
        self.use_flat_history()
        saved = dict(group={"id": "halo"}, settledOverride="settled")
        self.add("child", lineage={"relationshipToParent": "subagent"}, **saved)
        self.add("side", lineage={"sideChat": True}, **saved)
        self.add("workflow", lineage={"workflowStep": True}, **saved)
        self.add("remote", delegatedFrom={"environmentId": "elsewhere"}, **saved)
        self.add("other", "outside", **saved)
        self.add("manual", group={"id": "elsewhere"}, settledOverride="settled")
        self.add("snooze", group={"id": "halo"}, snoozedUntil="2035-01-01")
        self.assertEqual(self.sidebar(), ({}, []))

    def test_repair_only_missing_pin_and_preceding_groups(self):
        self.use_flat_history()
        self.add("siso", group={"id": "siso"}, pinnedAt=START, pinOrderKey="a")
        self.add("lost", group={"id": "halo"}, settledOverride="settled")
        self.add("remaining", group={"id": "halo"})
        self.add("eric", group={"id": "eric"}, pinnedAt=START, pinOrderKey="c")
        self.add("personal", group={"id": "personal"}, pinnedAt=START, pinOrderKey="d")
        parked, jobs = self.sidebar()
        self.assertEqual(parked, {"lost": "halo"})
        self.assertEqual([(j["action"], j["threadId"]) for j in jobs],
                         [("flatten", "lost"), ("pin", "remaining"), ("raise", "siso")])
        self.change("remaining", "payload_json", '{"group":{"id":"halo"},"pinnedAt":"now"}')
        self.change("lost", "payload_json", '{"settledOverride":"settled"}')
        self.assertEqual(self.sidebar(settledGroups=parked), (parked, []))

    def test_last_member_settles_without_resurrecting_empty_heading(self):
        self.use_flat_history()
        self.add("last", group={"id": "siso"}, settledOverride="settled")
        self.add("eric", group={"id": "eric"}, pinnedAt=START)
        parked, jobs = self.sidebar()
        self.assertEqual(parked, {"last": "siso"})
        self.assertEqual([j["action"] for j in jobs], ["flatten"])

    def test_user_drag_is_respected_when_all_have_pins(self):
        self.use_flat_history()
        self.add("siso", group={"id": "siso"}, pinnedAt=START, pinOrderKey="b")
        self.add("eric", group={"id": "eric"}, pinnedAt=START, pinOrderKey="a")
        self.assertEqual(self.sidebar(), ({}, []))

    def test_project_and_topic_rules(self):
        groups = self.cfg["groups"]
        for title in ["HALO Agency", "halo platform", "HALO Streaming", "HALO", "Halo v3"]:
            self.assertEqual(destination("siso", title, groups), "halo")
        for title in ["Agent Kit", "bedrock release", "SISO R&D · Astra", "SISO Agency"]:
            self.assertEqual(destination("siso", title, groups), "siso")
        self.assertEqual(destination("halo", "Bedrock integration", groups), "halo")
        self.assertEqual(destination("eric", "Explain Bedrock Direction to Eric", groups), "eric")
        self.assertEqual(destination("eric", "Compare HALO setup", groups), "eric")
        self.assertEqual(destination("personal", "Home boiler", groups), "personal")
        self.assertIsNone(destination(None, "HALO", groups))

    def test_web_mobile_and_agent(self):
        self.add("web", "s")
        self.add("mobile", "e", creationSource="mobile")
        self.add("mcp", "h", createdBy="agent", creationSource="mcp")
        self.add("home", "p")
        self.scan()
        self.assertEqual(self.writes, [("web", "siso"), ("mobile", "eric"), ("mcp", "halo"), ("home", "personal")])
        self.assertEqual(self.db.execute(f"SELECT count(*) FROM {TABLE} WHERE payload_json LIKE '%group%'").fetchone()[0], 0)

    def test_exclusions(self):
        self.add("excluded", "someone-else", "HALO")
        self.add("old", created="2027-01-14T00:00:00.000Z")
        self.add("archived", archived=START)
        self.add("deleted", deleted=START)
        self.add("settled", settledOverride="settled")
        self.add("snoozed", snoozedUntil="2030-01-01")
        self.add("child", lineage={"relationshipToParent": "subagent"})
        self.add("delegated", delegatedFrom={"environmentId": "other"})
        self.add("workflow", workflowRun={})
        self.add("provider", creationSource="provider")
        self.add("system", createdBy="system")
        self.add("chosen", group={"id": "manual"})
        self.assertEqual(self.scan(), 0)

    def test_delayed_title_and_restart(self):
        self.add("draft", title="New thread")
        self.add("normal", title="A project")
        self.assertEqual(self.scan(1), 0)
        self.assertEqual(self.scan(12), 1)
        self.change("draft", "title", "HALO Agency")
        self.assertEqual(self.scan(19), 1)
        self.assertEqual(self.scan(30), 0)
        self.assertEqual(self.writes, [("normal", "siso"), ("draft", "halo")])

    def test_explicit_group_wins_and_ungroup_sticks(self):
        self.add("a")
        self.scan(1)
        self.change("a", "payload_json", json.dumps({"group": {"id": "mine"}, "createdBy": "user", "creationSource": "web"}))
        self.scan(12)
        self.change("a", "payload_json", json.dumps({"createdBy": "user", "creationSource": "web"}))
        self.assertEqual(self.scan(17), 0)
        self.assertFalse(self.writes)

    def test_same_title_different_thread_and_renames(self):
        self.add("first", title="HALO v3")
        self.scan()
        self.change("first", "title", "SISO")
        self.add("second", title="HALO v3")
        self.scan()
        self.assertEqual(self.writes, [("first", "halo"), ("second", "halo")])

    def test_retry_only_pending_items_after_partial_failure(self):
        self.add("first")
        self.add("second")
        with self.assertRaises(RuntimeError):
            step(self.cfg, self.path, NOW + 10, Mock(return_value=["first"]))
        self.scan()
        self.assertEqual(self.writes, [("second", "siso")])

    def test_no_live_server_or_lost_reply(self):
        self.add("first", title="Untitled")
        with self.assertRaises(OSError):
            step(self.cfg, self.path, NOW + 90, Mock(side_effect=OSError))
        self.scan(100)
        self.assertEqual(self.writes, [("first", "siso")])


GROUP = {"id": "bedrock", "name": "Bedrock"}
OTHER = {"id": "another", "name": "Another"}
ACTIVE = {"threadId": "a", "projectId": "work", "settled": False, "snoozed": False,
          "pinned": False, "group": GROUP}
UNPIN, PIN = ("t3_thread_organize", "unpin"), ("t3_thread_organize", "pin")


def writes(action, *states):
    """The writes made when successive fresh reads of the thread return these states."""
    states, calls = list(states), []

    def call(name, args):
        if name != "t3_thread_list":
            calls.append((name, args["action"]))
            return {}
        row = states.pop(0)
        return {"threads": [row] if row else [], "nextCursor": None}

    job = {"action": action, "projectId": "work", "threadId": "a", "group": GROUP}
    tool["apply_jobs"]([job], call)
    return calls


class Client(unittest.TestCase):
    def test_flatten_only_the_intended_settled_group(self):
        settled = {**ACTIVE, "settled": True}
        self.assertEqual(writes("flatten", settled), [("t3_thread_group", "ungroup")])
        for row in (ACTIVE, {**settled, "group": OTHER}, {**settled, "projectId": "elsewhere"}):
            self.assertEqual(writes("flatten", row), [])

    def test_reopen_restores_once_with_user_choices_first(self):
        free = {**ACTIVE, "group": None}
        self.assertEqual(writes("restore", free), [("t3_thread_group", "group")])
        for row in ({**ACTIVE, "group": OTHER}, {**free, "snoozed": True},
                    {**free, "settled": True}):
            self.assertEqual(writes("restore", row), [])

    def test_only_a_live_member_of_the_group_takes_a_pin(self):
        self.assertEqual(writes("pin", ACTIVE), [PIN])
        for change in ({"settled": True}, {"snoozed": True}, {"pinned": True},
                       {"group": None}, {"group": OTHER}, {"projectId": "other"}):
            self.assertEqual(writes("pin", {**ACTIVE, **change}), [])

    def test_recheck_between_unpin_and_pin(self):
        pinned = {**ACTIVE, "pinned": True}
        self.assertEqual(writes("raise", pinned, ACTIVE), [UNPIN, PIN])
        for row in (None, {**ACTIVE, "settled": True}, {**ACTIVE, "snoozed": True},
                    {**ACTIVE, "group": None}, {**ACTIVE, "projectId": "other"}):
            self.assertEqual(writes("raise", pinned, row), [UNPIN])

    def test_a_failed_command_says_why_and_never_prints_its_stdout(self):
        script = "import sys; print('secret-token'); sys.exit('schema mismatch')"
        with self.assertRaises(RuntimeError) as caught:
            tool["run_t3"]([sys.executable, "-c", script], Path("/nowhere"),
                           "auth", "session", "issue")
        self.assertIn("t3 auth session issue exited 1: schema mismatch", str(caught.exception))
        self.assertNotIn("secret-token", str(caught.exception))

    def test_full_access_sign_in_is_revoked_even_when_filing_fails(self):
        seen = []

        def post(url, body, token=None, form=False):
            path = url.removeprefix("http://t3")
            seen.append(path)
            return {
                "/api/auth/pairing-token": {"credential": "approval"},
                "/oauth/mcp/register": {"client_id": "app"},
                "/oauth/mcp/decision": {"redirectTo": "http://127.0.0.1/callback?code=c"},
                "/oauth/mcp/token": {"access_token": "token"},
                "/oauth/mcp/revoke": None,
            }[path]

        def cli(command, base_dir, *args):
            seen.append(args[2])
            return '{"token": "owner", "sessionId": "s1"}'

        sign_in = tool["full_access_token"]
        with patch.dict(sign_in.__wrapped__.__globals__, {"http_post": post, "run_t3": cli}):
            with self.assertRaises(ValueError), sign_in([], "http://t3", Path("/x")):
                raise ValueError("filing failed")
        self.assertEqual(seen[0], "issue")
        self.assertEqual(seen[-2:], ["/oauth/mcp/revoke", "revoke"])
