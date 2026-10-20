// @effect-diagnostics nodeBuiltinImport:off -- fixtures and guard probes use isolated files and sockets.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeNet from "node:net";
import * as NodeSqlite from "node:sqlite";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as DatabaseArchive from "./DatabaseArchive.ts";
import { doctorCommand } from "../cli/doctor.ts";

vi.mock("node:net", async (original) => ({ ...(await original<typeof import("node:net")>()) }));
vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()) }));

const old = "2020-01-01T00:00:00.000Z";
const recent = () => "2099-01-01T00:00:00.000Z";
const directories: string[] = [];
beforeEach(() => {
  const connect = NodeNet.createConnection;
  vi.spyOn(NodeNet, "createConnection").mockImplementation(((options: NodeNet.NetConnectOpts) => {
    // The machine's real :5490 server is unrelated to these offline fixtures.
    if ("port" in options && options.port === 5490) {
      const socket = new NodeNet.Socket();
      queueMicrotask(() =>
        socket.emit("error", Object.assign(new Error("offline fixture"), { code: "ECONNREFUSED" })),
      );
      return socket;
    }
    return connect(options);
  }) as typeof NodeNet.createConnection);
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) NodeFS.rmSync(directory, { recursive: true });
});

const run = (baseDir: string, apply = false, olderThan = "14d") =>
  Effect.flatMap(DatabaseArchive.DatabaseArchive, (service) =>
    service.run({ baseDir, apply, olderThan }),
  ).pipe(Effect.provide(DatabaseArchive.layer));

const fixture = Effect.fn("archiveFixture")(function* () {
  const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-archive-test-"));
  directories.push(baseDir);
  const stateDir = NodePath.join(baseDir, "userdata");
  const databasePath = NodePath.join(stateDir, "statev2.sqlite");
  yield* Effect.void.pipe(
    Effect.provide(Sqlite.layerFromPath(databasePath).pipe(Layer.provide(NodeServices.layer))),
  );
  const db = new NodeSqlite.DatabaseSync(databasePath);
  db.exec("PRAGMA journal_mode = DELETE; PRAGMA auto_vacuum = NONE; VACUUM;");
  // A future thread-keyed table proves discovery is not a frozen table allowlist.
  db.exec(
    "CREATE TABLE future_thread_rows (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, updated_at TEXT, value BLOB)",
  );
  const thread = (
    id: string,
    options: { archived?: string | null; deleted?: string | null; updated?: string } = {},
  ) => {
    const archivedAt = options.archived === undefined ? old : options.archived;
    const updatedAt = options.updated ?? old;
    const payload = JSON.stringify({
      id,
      projectId: "project-1",
      title: id,
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      forkedFrom: null,
      createdAt: old,
      updatedAt,
      archivedAt,
      deletedAt: options.deleted ?? null,
    });
    db.prepare(`INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, archived_at, deleted_at, payload_json)
      VALUES (?, 'project-1', ?, 'codex', 'full-access', 'default', ?, ?, ?, ?, ?)`).run(
      id,
      id,
      old,
      updatedAt,
      archivedAt,
      options.deleted ?? null,
      payload,
    );
    db.prepare(`INSERT INTO orchestration_events
      (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version)
      VALUES (?, 'thread', ?, 1, 'thread.created', ?, 'user', ?, '{}', 2)`).run(
      `event:${id}`,
      id,
      old,
      payload,
    );
    db.prepare("INSERT INTO future_thread_rows VALUES (?, ?, ?, zeroblob(65536))").run(id, id, old);
  };
  const close = () => {
    db.exec(`UPDATE orchestration_v2_projection_metadata SET last_sequence =
      (SELECT COALESCE(MAX(sequence), 0) FROM orchestration_events WHERE application_event_version = 2 AND aggregate_kind = 'thread')
      WHERE projection_name = 'thread-projections'`);
    db.exec(
      `UPDATE orchestration_v2_projection_metadata SET schema_version = ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION}`,
    );
    db.close();
  };
  return { baseDir, stateDir, databasePath, db, thread, close };
});

const read = <T>(path: string, query: string): T[] => {
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(query).all() as T[];
  } finally {
    db.close();
  }
};

it.live(
  "dry run reports logical bytes and every thread-owned table without changing any files",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.thread("cold");
      f.thread("active", { archived: null });
      f.close();
      const before = NodeFS.readFileSync(f.databasePath);
      const listing = NodeFS.readdirSync(f.stateDir);
      const result = yield* run(f.baseDir);
      expect(result.threads).toBe(1);
      expect(result.tables.find((table) => table.table === "future_thread_rows")).toMatchObject({
        rows: 1,
      });
      expect(result.tables.reduce((sum, table) => sum + table.bytes, 0)).toBeGreaterThan(65536);
      expect(NodeFS.readFileSync(f.databasePath)).toEqual(before);
      expect(NodeFS.readdirSync(f.stateDir)).toEqual(listing);
    }),
);

it.live("doctor archive parses the requested flags and defaults to a dry run", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.thread("cold");
    f.close();
    const before = NodeFS.readFileSync(f.databasePath);
    yield* Effect.gen(function* () {
      yield* Command.runWith(doctorCommand, { version: "0.0.0" })([
        "archive",
        "--base-dir",
        f.baseDir,
        "--older-than",
        "14d",
      ]);
      expect((yield* TestConsole.logLines).join("\n")).toContain("Dry run: 1 threads");
    }).pipe(
      Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer, TestConsole.layer)),
    );
    expect(NodeFS.readFileSync(f.databasePath)).toEqual(before);
  }),
);

it.live(
  "moves multiple batches, preserves the full original, shrinks the hot DB and supports server reads",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.thread("active", { archived: null });
      for (let i = 0; i < 27; i++) f.thread(`cold-${String(i).padStart(2, "0")}`);
      f.thread("deleted", { archived: null, deleted: old });
      f.db.exec(`INSERT INTO orchestration_v2_projection_context_transfers
    (context_transfer_id, source_thread_id, target_thread_id, type, status, updated_at, payload_json)
    VALUES ('link', 'cold-00', 'cold-26', 'test', 'completed', '${old}', '{}')`);
      f.db.exec(`INSERT INTO orchestration_command_receipts
    (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type)
    VALUES ('receipt', 'thread', 'cold-00', '${old}', 1, 'accepted', 'test')`);
      f.db
        .exec(`INSERT INTO provider_session_runtime (thread_id, provider_name, adapter_key, runtime_mode, status, last_seen_at)
    VALUES ('cold-00', 'codex', 'codex', 'full-access', 'stopped', '${old}')`);
      f.db.exec(`INSERT INTO orchestration_v2_projection_turn_items
    (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
    VALUES ('item', 'cold-00', 1, 'assistant_message', 'completed', '${old}', '{"text":"synthetic text"}')`);
      f.close();
      const result = yield* run(f.baseDir, true);
      expect(result.threads).toBe(28);
      expect(result.afterBytes).toBeLessThan(result.databaseBytes - 1024 ** 2);
      expect(
        read(result.backupPath!, "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads"),
      ).toEqual([{ n: 29 }]);
      expect(
        read(result.archivePath, "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads"),
      ).toEqual([{ n: 28 }]);
      expect(
        read(result.archivePath, "SELECT COUNT(*) AS n FROM orchestration_command_receipts"),
      ).toEqual([{ n: 1 }]);
      expect(
        read(result.archivePath, "SELECT COUNT(*) AS n FROM provider_session_runtime"),
      ).toEqual([{ n: 1 }]);
      expect(
        read(
          result.archivePath,
          "SELECT COUNT(*) AS n FROM orchestration_v2_projection_turn_items",
        ),
      ).toEqual([{ n: 1 }]);
      expect(
        read(
          result.archivePath,
          "SELECT COUNT(*) AS n FROM orchestration_v2_projection_context_transfers",
        ),
      ).toEqual([{ n: 1 }]);
      expect(read(result.archivePath, "SELECT COUNT(*) AS n FROM effect_sql_migrations")).toEqual(
        read(f.databasePath, "SELECT COUNT(*) AS n FROM effect_sql_migrations"),
      );
      expect(
        read(f.databasePath, "SELECT thread_id FROM orchestration_v2_projection_threads"),
      ).toEqual([{ thread_id: "active" }]);
      expect(read(f.databasePath, "PRAGMA auto_vacuum")).toEqual([{ auto_vacuum: 2 }]);
      expect(read(f.databasePath, "PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
      expect(
        read(f.databasePath, "SELECT seq FROM sqlite_sequence WHERE name = 'orchestration_events'"),
      ).toEqual([{ seq: 29 }]);
      const verification = ProjectionMaintenance.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
            Layer.provideMerge(Sqlite.layerFromPath(f.databasePath)),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        const verified = yield* maintenance.verify;
        expect(verified).toEqual({
          ...verified,
          valid: true,
          unreadableThreadIds: [],
          missingThreadIds: [],
          unexpectedThreadIds: [],
        });
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        expect(
          (yield* projections.getThread(ThreadId.make("cold-00")).pipe(Effect.flip))._tag,
        ).toBe("ProjectionStoreThreadNotFoundError");
        expect((yield* projections.getThread(ThreadId.make("active"))).id).toBe("active");
      }).pipe(Effect.provide(verification.pipe(Layer.provideMerge(NodeServices.layer))));
      expect((yield* run(f.baseDir, true)).threads).toBe(0);
    }),
);

it.live(
  "keeps recently archived/deleted threads and old threads with recent or invalid child activity",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.thread("cold");
      f.thread("recent-archive", { archived: recent() });
      f.thread("recent-delete", { archived: null, deleted: recent() });
      f.thread("recent-event");
      f.thread("recent-child");
      f.thread("invalid-child");
      f.db
        .prepare("UPDATE orchestration_events SET occurred_at = ? WHERE stream_id = 'recent-event'")
        .run(recent());
      f.db
        .prepare("UPDATE future_thread_rows SET updated_at = ? WHERE thread_id = 'recent-child'")
        .run(recent());
      f.db.exec(
        "UPDATE future_thread_rows SET updated_at = 'invalid' WHERE thread_id = 'invalid-child'",
      );
      f.close();
      expect((yield* run(f.baseDir)).threads).toBe(1);
    }),
);

it.live.each(["0d", "-1d", "1h", "garbage", "9999999999999999999999d"])(
  "rejects invalid age %s",
  (age) =>
    Effect.gen(function* () {
      expect((yield* run("/does-not-exist", false, age).pipe(Effect.flip)).message).toMatch(
        "--older-than",
      );
    }),
);

it.live("refuses a live server PID before opening or creating databases", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.close();
    NodeFS.writeFileSync(
      NodePath.join(f.stateDir, "server-runtime.json"),
      JSON.stringify({ pid: process.pid, port: 5490 }),
    );
    expect((yield* run(f.baseDir, true).pipe(Effect.flip)).message).toMatch("is alive");
    expect(NodeFS.readdirSync(f.stateDir).filter((name) => name.includes("archive"))).toEqual([]);
  }),
);

it.live("refuses a listener recorded on a custom port, even with a stale PID", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.close();
    const listener = NodeNet.createServer();
    yield* Effect.promise(
      () => new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve)),
    );
    try {
      const address = listener.address() as NodeNet.AddressInfo;
      NodeFS.writeFileSync(
        NodePath.join(f.stateDir, "server-runtime.json"),
        JSON.stringify({ pid: 2147483647, port: address.port }),
      );
      expect((yield* run(f.baseDir, true).pipe(Effect.flip)).message).toMatch("is listening");
    } finally {
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve, reject) =>
            listener.close((error) => (error ? reject(error) : resolve())),
          ),
      );
    }
  }),
);

it.live("refuses the default :5490 listener without a runtime record", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.close();
    vi.mocked(NodeNet.createConnection).mockImplementationOnce(() => {
      const socket = new NodeNet.Socket();
      queueMicrotask(() => socket.emit("connect"));
      return socket;
    });
    expect((yield* run(f.baseDir, true).pipe(Effect.flip)).message).toMatch("127.0.0.1:5490");
  }),
);

it.live("refuses when free disk is less than DB size plus 1 GiB", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.thread("cold");
    f.close();
    vi.spyOn(NodeFS, "statfsSync").mockReturnValue({ bavail: 1, bsize: 4096 } as NodeFS.StatsFs);
    expect((yield* run(f.baseDir, true).pipe(Effect.flip)).message).toMatch(
      "Insufficient free disk",
    );
    expect(NodeFS.readdirSync(f.stateDir).filter((name) => name.includes("archive"))).toEqual([]);
  }),
);

it.live("refuses an open database connection without replacing the hot DB", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.thread("cold");
    f.close();
    const server = new NodeSqlite.DatabaseSync(f.databasePath);
    server.exec("BEGIN; SELECT * FROM orchestration_v2_projection_threads");
    try {
      expect((yield* run(f.baseDir, true).pipe(Effect.flip)).message).toMatch(/locked/);
    } finally {
      server.close();
    }
    expect(read(f.databasePath, "SELECT COUNT(*) AS n FROM future_thread_rows")).toEqual([
      { n: 1 },
    ]);
  }),
);

it.live("rolls back a conflicting archive copy and keeps the original authoritative", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.thread("cold");
    const archivePath = NodePath.join(f.stateDir, "statev2-archive.sqlite");
    f.db.prepare("VACUUM INTO ?").run(archivePath);
    const cold = new NodeSqlite.DatabaseSync(archivePath);
    cold.exec("UPDATE orchestration_v2_projection_threads SET title = 'conflict'");
    cold.close();
    f.close();
    expect((yield* run(f.baseDir, true).pipe(Effect.flip)).message).toMatch(
      "copy verification failed",
    );
    expect(read(f.databasePath, "SELECT title FROM orchestration_v2_projection_threads")).toEqual([
      { title: "cold" },
    ]);
    expect(read(f.databasePath, "SELECT COUNT(*) AS n FROM future_thread_rows")).toEqual([
      { n: 1 },
    ]);
    expect(NodeFS.readdirSync(f.stateDir).some((name) => name.includes("pre-archive"))).toBe(false);
  }),
);

it.live("refuses an incompatible existing archive schema", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.thread("cold");
    f.close();
    const cold = new NodeSqlite.DatabaseSync(NodePath.join(f.stateDir, "statev2-archive.sqlite"));
    cold.exec("CREATE TABLE incompatible (value TEXT)");
    cold.close();
    expect((yield* run(f.baseDir, true).pipe(Effect.flip)).message).toMatch("schema differs");
    expect(read(f.databasePath, "SELECT COUNT(*) AS n FROM future_thread_rows")).toEqual([
      { n: 1 },
    ]);
  }),
);

it.live(
  "retains the original on publication failure and can retry already committed archive batches",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      for (let i = 0; i < 26; i++) f.thread(`cold-${i}`);
      f.close();
      vi.spyOn(NodeFS, "renameSync").mockImplementationOnce(() => {
        throw new Error("publication failure");
      });
      expect((yield* run(f.baseDir, true).pipe(Effect.flip)).message).toMatch(
        "publication failure",
      );
      expect(
        read(f.databasePath, "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads"),
      ).toEqual([{ n: 26 }]);
      expect(
        read(
          NodePath.join(f.stateDir, "statev2-archive.sqlite"),
          "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads",
        ),
      ).toEqual([{ n: 26 }]);
      const retry = yield* run(f.baseDir, true);
      expect(retry.threads).toBe(26);
      expect(
        read(f.databasePath, "SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads"),
      ).toEqual([{ n: 0 }]);
    }),
);
