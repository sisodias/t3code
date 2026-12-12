import json
import runpy
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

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
            "projects": {"s": "general", "b": "bedrock", "h": "halo"},
            "groups": {k: {"id": k, "name": k} for k in ("general", "bedrock", "kit", "halo")},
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
        self.cfg["sidebarOrder"] = ["general", "bedrock", "kit", "halo"]

    def sidebar(self, **state):
        return tool["sidebar_jobs"](self.db, self.cfg, state)

    def test_settle_is_flat_and_reopen_restores_exact_group_after_restart(self):
        self.use_flat_history()
        self.add("old", "s", title="Ambiguous", created="2026-01-01T00:00:00Z",
                 group={"id": "bedrock"}, settledOverride="settled")
        submit = Mock(return_value=["old"])
        step(self.cfg, self.path, NOW, submit)
        self.assertEqual(submit.call_args.args[1][0]["action"], "flatten")
        self.change("old", "payload_json", '{"settledOverride":"settled"}')
        self.assertEqual(self.scan(), 0)
        self.assertEqual(json.loads(self.path.read_text())["settledGroups"], {"old": "bedrock"})
        self.change("old", "payload_json", '{"settledOverride":"active"}')
        self.scan()
        self.assertEqual(self.writes, [("old", "bedrock")])
        self.assertEqual(self.scan(40), 0)
        self.assertEqual(json.loads(self.path.read_text())["settledGroups"], {})

    def test_ungroup_retry_and_manual_move_are_safe(self):
        self.use_flat_history()
        self.add("old", group={"id": "kit"}, settledOverride="settled")
        with self.assertRaises(OSError):
            step(self.cfg, self.path, NOW, Mock(side_effect=OSError))
        self.assertEqual(json.loads(self.path.read_text())["settledGroups"], {"old": "kit"})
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
        self.add("general", group={"id": "general"}, pinnedAt=START, pinOrderKey="a")
        self.add("lost", group={"id": "bedrock"}, settledOverride="settled")
        self.add("remaining", group={"id": "bedrock"})
        self.add("kit", group={"id": "kit"}, pinnedAt=START, pinOrderKey="c")
        self.add("halo", group={"id": "halo"}, pinnedAt=START, pinOrderKey="d")
        parked, jobs = self.sidebar()
        self.assertEqual(parked, {"lost": "bedrock"})
        self.assertEqual([(j["action"], j["threadId"]) for j in jobs],
                         [("flatten", "lost"), ("pin", "remaining"), ("raise", "general")])
        self.change("remaining", "payload_json", '{"group":{"id":"bedrock"},"pinnedAt":"now"}')
        self.change("lost", "payload_json", '{"settledOverride":"settled"}')
        self.assertEqual(self.sidebar(settledGroups=parked), (parked, []))

    def test_last_member_settles_without_resurrecting_empty_heading(self):
        self.use_flat_history()
        self.add("last", group={"id": "general"}, settledOverride="settled")
        self.add("kit", group={"id": "kit"}, pinnedAt=START)
        parked, jobs = self.sidebar()
        self.assertEqual(parked, {"last": "general"})
        self.assertEqual([j["action"] for j in jobs], ["flatten"])

    def test_user_drag_is_respected_when_all_have_pins(self):
        self.use_flat_history()
        self.add("general", group={"id": "general"}, pinnedAt=START, pinOrderKey="b")
        self.add("kit", group={"id": "kit"}, pinnedAt=START, pinOrderKey="a")
        self.assertEqual(self.sidebar(), ({}, []))

    def test_project_and_topic_rules(self):
        for title in ["HALO Agency", "halo platform", "HALO Streaming", "HALO", "Halo v3"]:
            self.assertEqual(destination("general", title), "halo")
        for title in ["Agent Kit", "agent-kit", "AgentKit", "Bedrock agent_kit"]:
            self.assertEqual(destination("bedrock", title), "kit")
        self.assertEqual(destination("general", "bedrock release"), "bedrock")
        self.assertEqual(destination("halo", "Bedrock integration"), "halo")
        self.assertEqual(destination("general", "SISO Agency"), "general")
        self.assertEqual(destination("bedrock", "SISO Agency"), "general")
        self.assertEqual(destination("general", "Agent kitchen"), "general")
        self.assertIsNone(destination(None, "HALO"))

    def test_web_mobile_and_agent(self):
        self.add("web")
        self.add("mobile", "b", creationSource="mobile")
        self.add("mcp", "h", createdBy="agent", creationSource="mcp")
        self.scan()
        self.assertEqual(self.writes, [("web", "general"), ("mobile", "bedrock"), ("mcp", "halo")])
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
        self.change("draft", "title", "Agent Kit")
        self.assertEqual(self.scan(19), 1)
        self.assertEqual(self.scan(30), 0)
        self.assertEqual(self.writes, [("normal", "general"), ("draft", "kit")])

    def test_explicit_group_wins_and_ungroup_sticks(self):
        self.add("a")
        self.scan(1)
        self.change("a", "payload_json", json.dumps({"group": {"id": "mine"}, "createdBy": "user", "creationSource": "web"}))
        self.scan(12)
        self.change("a", "payload_json", json.dumps({"createdBy": "user", "creationSource": "web"}))
        self.assertEqual(self.scan(17), 0)
        self.assertFalse(self.writes)

    def test_same_title_different_thread_and_renames(self):
        self.add("first", title="AgentKit")
        self.scan()
        self.change("first", "title", "HALO")
        self.add("second", title="AgentKit")
        self.scan()
        self.assertEqual(self.writes, [("first", "kit"), ("second", "kit")])

    def test_retry_only_pending_items_after_partial_failure(self):
        self.add("first")
        self.add("second")
        with self.assertRaises(RuntimeError):
            step(self.cfg, self.path, NOW + 10, Mock(return_value=["first"]))
        self.scan()
        self.assertEqual(self.writes, [("second", "general")])

    def test_no_live_server_or_lost_reply(self):
        self.add("first", title="Untitled")
        with self.assertRaises(OSError):
            step(self.cfg, self.path, NOW + 90, Mock(side_effect=OSError))
        self.scan(100)
        self.assertEqual(self.writes, [("first", "general")])
