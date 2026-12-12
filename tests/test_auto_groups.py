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
        archived_at TEXT,deleted_at TEXT,payload_json TEXT)""")
        self.writes = []

    def add(self, id, project="s", title="Topic", created=START, archived=None, deleted=None, **metadata):
        data = {"createdBy": "user", "creationSource": "web", **metadata}
        self.db.execute(f"INSERT INTO {TABLE} VALUES (?,?,?,?,?,?,?)",
                        (id, project, title, created, archived, deleted, json.dumps(data)))
        self.db.commit()

    def change(self, id, key, value):
        self.db.execute(f"UPDATE {TABLE} SET {key}=? WHERE thread_id=?", (value, id))
        self.db.commit()

    def scan(self, seconds=20):
        def write(config, jobs):
            self.writes.extend((j["threadId"], j["group"]["id"]) for j in jobs)
            return [j["threadId"] for j in jobs]
        return step(self.cfg, self.path, NOW + seconds, write)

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
