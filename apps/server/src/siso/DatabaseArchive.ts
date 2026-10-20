// @effect-diagnostics nodeBuiltinImport:off -- offline SQLite maintenance owns its connections and filesystem lifetime.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { isProcessAlive } from "../serverRuntimeState.ts";

export class DatabaseArchiveError extends Schema.TaggedError<DatabaseArchiveError>()(
  "DatabaseArchiveError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

interface ArchiveInput {
  readonly baseDir: string;
  readonly olderThan: string;
  readonly apply: boolean;
}

interface TableSummary {
  readonly table: string;
  readonly rows: number;
  /** Logical row bytes, excluding indexes and SQLite page overhead. */
  readonly bytes: number;
}

interface ArchiveResult {
  readonly threads: number;
  readonly tables: ReadonlyArray<TableSummary>;
  readonly databaseBytes: number;
  readonly requiredFreeBytes: number;
  readonly archivePath: string;
  readonly backupPath?: string;
  readonly afterBytes?: number;
}

export class DatabaseArchive extends Context.Service<
  DatabaseArchive,
  { readonly run: (input: ArchiveInput) => Effect.Effect<ArchiveResult, DatabaseArchiveError> }
>()("t3/siso/DatabaseArchive") {}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const scalar = (db: NodeSqlite.DatabaseSync, sql: string, args: NodeSqlite.SQLInputValue[] = []) =>
  Number(Object.values(db.prepare(sql).get(...args) ?? {})[0] ?? 0);
const rows = <T>(db: NodeSqlite.DatabaseSync, sql: string, args: NodeSqlite.SQLInputValue[] = []) =>
  db.prepare(sql).all(...args) as T[];

const integrity = (db: NodeSqlite.DatabaseSync, schema = "main") => {
  const result = rows<Record<string, unknown>>(db, `PRAGMA ${schema}.integrity_check`);
  if (result.length !== 1 || Object.values(result[0]!)[0] !== "ok") {
    throw new Error(`integrity_check failed for ${schema}; all files retained`);
  }
  if (rows(db, `PRAGMA ${schema}.foreign_key_check`).length > 0) {
    throw new Error(`foreign_key_check failed for ${schema}; all files retained`);
  }
};

const assertOffline = async (stateDir: string) => {
  const runtimePath = NodePath.join(stateDir, "server-runtime.json");
  const ports = new Set([5490]);
  if (NodeFS.existsSync(runtimePath)) {
    const runtime: { pid?: number; port?: number } = JSON.parse(
      NodeFS.readFileSync(runtimePath, "utf8"),
    );
    if (!Number.isInteger(runtime.pid) || !Number.isInteger(runtime.port)) {
      throw new Error(
        "Cannot validate server-runtime.json; stop the server and repair its runtime record",
      );
    }
    if (isProcessAlive(runtime.pid!))
      throw new Error(`Server pid ${runtime.pid} is alive; stop it first`);
    ports.add(runtime.port!);
  }
  for (const port of ports) {
    for (const host of ["127.0.0.1", "::1"]) {
      await new Promise<void>((resolve, reject) => {
        const socket = NodeNet.createConnection({ host, port });
        socket.once("connect", () => {
          socket.destroy();
          reject(new Error(`Server is listening on ${host}:${port}; stop it first`));
        });
        socket.setTimeout(1000, () => {
          socket.destroy();
          reject(new Error(`Cannot determine whether ${host}:${port} is offline`));
        });
        socket.once("error", (error: NodeJS.ErrnoException) => {
          socket.destroy();
          if (["ECONNREFUSED", "EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(error.code ?? ""))
            resolve();
          else reject(error);
        });
      });
    }
  }
};

const schemaRows = (db: NodeSqlite.DatabaseSync) =>
  rows<{ type: string; name: string; sql: string }>(
    db,
    `SELECT type, name, sql FROM sqlite_schema
     WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
     ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, type, name`,
  );

const threadTables = (db: NodeSqlite.DatabaseSync) =>
  schemaRows(db)
    .filter((row) => row.type === "table")
    .flatMap(({ name }) => {
      const columns = rows<{ name: string; hidden: number }>(
        db,
        `PRAGMA table_xinfo(${quote(name)})`,
      )
        .filter((column) => column.hidden === 0)
        .map((column) => column.name);
      const keys = columns.filter((column) =>
        ["thread_id", "source_thread_id", "target_thread_id"].includes(column),
      );
      if (columns.includes("aggregate_kind")) {
        if (columns.includes("stream_id")) keys.push("stream_id");
        else if (columns.includes("aggregate_id")) keys.push("aggregate_id");
      }
      if (keys.length === 0) return [];
      const predicate = (ids: string) =>
        keys
          .map(
            (key) =>
              `${["stream_id", "aggregate_id"].includes(key) ? "aggregate_kind = 'thread' AND " : ""}${quote(key)} IN (${ids})`,
          )
          .map((part) => `(${part})`)
          .join(" OR ");
      return [{ name, columns, predicate }];
    });

const plan = (db: NodeSqlite.DatabaseSync, cutoff: string) => {
  const tables = threadTables(db);
  // A projection timestamp alone misses provider activity and late-arriving events.
  const activity = tables.flatMap((table) => {
    const timestamps = table.columns.filter((column) => column.endsWith("_at"));
    if (timestamps.length === 0) return [];
    const recent = timestamps
      .map(
        (column) =>
          `(${quote(column)} IS NOT NULL AND (julianday(${quote(column)}) IS NULL OR julianday(${quote(column)}) >= julianday(?)))`,
      )
      .join(" OR ");
    return [
      {
        sql: `NOT EXISTS (SELECT 1 FROM ${quote(table.name)} WHERE (${table.predicate("SELECT t.thread_id")}) AND (${recent}))`,
        args: timestamps.map(() => cutoff),
      },
    ];
  });
  const threads = rows<{ thread_id: string }>(
    db,
    `SELECT t.thread_id FROM orchestration_v2_projection_threads t
     WHERE (t.archived_at IS NOT NULL OR t.deleted_at IS NOT NULL)
       AND ${activity.map((part) => part.sql).join(" AND ")}
     ORDER BY t.thread_id`,
    activity.flatMap((part) => part.args),
  );
  const ids = threads.map((thread) => thread.thread_id);
  db.exec("CREATE TEMP TABLE archive_candidates (thread_id TEXT PRIMARY KEY)");
  const insertCandidate = db.prepare("INSERT INTO temp.archive_candidates VALUES (?)");
  for (const id of ids) insertCandidate.run(id);
  // Bound SQLite parameter counts and rollback journals, even for very large histories.
  const batches = Array.from({ length: Math.ceil(ids.length / 25) }, (_, index) =>
    ids.slice(index * 25, index * 25 + 25),
  );
  const summaries = tables.map((table) => {
    // Count cross-thread links only once even when both endpoints are selected.
    const selected = "SELECT thread_id FROM temp.archive_candidates";
    const result = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(${table.columns.map((column) => `COALESCE(length(CAST(${quote(column)} AS BLOB)), 0)`).join(" + ")}), 0) AS bytes FROM ${quote(table.name)} WHERE ${table.predicate(selected)}`,
      )
      .get();
    const count = Number(result?.count ?? 0);
    const bytes = Number(result?.bytes ?? 0);
    return { table: table.name, rows: count, bytes };
  });
  return { tables, ids, batches, summaries };
};

const initializeArchive = (path: string, source: NodeSqlite.DatabaseSync) => {
  const fresh = !NodeFS.existsSync(path);
  if (fresh) NodeFS.closeSync(NodeFS.openSync(path, "wx", 0o600));
  const archive = new NodeSqlite.DatabaseSync(path);
  try {
    archive.exec("PRAGMA busy_timeout = 0; PRAGMA synchronous = FULL;");
    if (fresh) {
      archive.exec("BEGIN EXCLUSIVE");
      try {
        for (const row of schemaRows(source)) archive.exec(row.sql);
        if (schemaRows(source).some((row) => row.name === "effect_sql_migrations")) {
          const migrations = source.prepare("SELECT * FROM effect_sql_migrations").all();
          for (const migration of migrations) {
            archive
              .prepare(
                `INSERT INTO effect_sql_migrations (${Object.keys(migration).map(quote).join(",")}) VALUES (${Object.keys(
                  migration,
                )
                  .map(() => "?")
                  .join(",")})`,
              )
              .run(...Object.values(migration));
          }
        }
        archive.exec(`PRAGMA user_version = ${scalar(source, "PRAGMA user_version")}`);
        archive.exec(`PRAGMA application_id = ${scalar(source, "PRAGMA application_id")}`);
        archive.exec("COMMIT");
      } catch (error) {
        archive.exec("ROLLBACK");
        throw error;
      }
    }
    if (JSON.stringify(schemaRows(archive)) !== JSON.stringify(schemaRows(source))) {
      throw new Error(
        "Archive schema differs from hot database; use a matching archive or migrate it offline",
      );
    }
    archive.exec("PRAGMA journal_mode = DELETE");
    integrity(archive);
  } finally {
    archive.close();
  }
};

const runArchive = async (input: ArchiveInput, now: DateTime.Utc): Promise<ArchiveResult> => {
  const match = /^([1-9]\d*)d$/.exec(input.olderThan);
  const age = Number(match?.[1]);
  if (!Number.isSafeInteger(age) || age > 365000)
    throw new Error("--older-than must be positive days, for example 14d");
  const cutoff = DateTime.formatIso(DateTime.subtract(now, { days: age }));
  const stateDir = NodePath.join(NodePath.resolve(input.baseDir), "userdata");
  const databasePath = NodePath.join(stateDir, "statev2.sqlite");
  const archivePath = NodePath.join(stateDir, "statev2-archive.sqlite");
  await assertOffline(stateDir);
  const before = NodeFS.statSync(databasePath);
  const disk = NodeFS.statfsSync(stateDir);
  const freeBytes = disk.bavail * disk.bsize;
  if (freeBytes < before.size + 1024 ** 3)
    throw new Error("Insufficient free disk: need DB size + 1 GiB at minimum");
  const inspection = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  let inspected;
  try {
    inspected = plan(inspection, cutoff);
  } finally {
    inspection.close();
  }
  const requiredFreeBytes =
    before.size + 1024 ** 3 + inspected.summaries.reduce((sum, table) => sum + table.bytes * 2, 0);
  const result: ArchiveResult = {
    threads: inspected.ids.length,
    tables: inspected.summaries,
    databaseBytes: before.size,
    requiredFreeBytes,
    archivePath,
  };
  if (!input.apply || result.threads === 0) return result;
  if (freeBytes < requiredFreeBytes)
    throw new Error(
      `Insufficient free disk for working copy, archive and reserve: need ${requiredFreeBytes} bytes`,
    );
  const token = `${DateTime.formatIso(now).replaceAll(/[:.]/g, "-")}-${NodeCrypto.randomUUID()}`;
  const stagingPath = `${databasePath}.archiving-${token}`;
  const backupPath = `${databasePath}.pre-archive-${token}`;
  const source = new NodeSqlite.DatabaseSync(databasePath);
  let staging: NodeSqlite.DatabaseSync | undefined;
  try {
    // Keep the original complete. The lock also prevents a restarted server from
    // committing into an inode we are about to retire.
    source.exec(
      "PRAGMA busy_timeout = 0; PRAGMA journal_mode = DELETE; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;",
    );
    if (schemaRows(source).some((row) => row.type === "trigger"))
      throw new Error("Archive refuses schemas with triggers; deletion side effects need review");
    const selected = plan(source, cutoff);
    if (
      JSON.stringify(selected.ids) !== JSON.stringify(inspected.ids) ||
      JSON.stringify(selected.summaries) !== JSON.stringify(inspected.summaries)
    )
      throw new Error("Database changed during preflight; retry offline");
    integrity(source);
    source.exec("PRAGMA synchronous = FULL; PRAGMA auto_vacuum = INCREMENTAL;");
    source.prepare("VACUUM INTO ?").run(stagingPath);
    NodeFS.chmodSync(stagingPath, before.mode & 0o777);
    staging = new NodeSqlite.DatabaseSync(stagingPath);
    staging.exec(
      "PRAGMA busy_timeout = 0; PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA foreign_keys = OFF;",
    );
    if (scalar(staging, "PRAGMA auto_vacuum") !== 2)
      throw new Error("Working copy did not enable incremental auto_vacuum");
    initializeArchive(archivePath, staging);
    staging.prepare("ATTACH DATABASE ? AS cold").run(archivePath);
    staging.exec("PRAGMA cold.synchronous = FULL;");
    for (const batch of selected.batches) {
      staging.exec("BEGIN EXCLUSIVE");
      try {
        for (const table of selected.tables) {
          const where = table.predicate(batch.map(() => "?").join(","));
          const args = where.match(/\?/g)!.map((_, index) => batch[index % batch.length]!);
          const columns = table.columns.map(quote).join(",");
          const hot = `SELECT ${columns} FROM main.${quote(table.name)} WHERE ${where}`;
          const cold = `SELECT ${columns} FROM cold.${quote(table.name)} WHERE ${where}`;
          const count = scalar(staging, `SELECT COUNT(*) FROM (${hot})`, args);
          staging
            .prepare(`INSERT OR IGNORE INTO cold.${quote(table.name)} (${columns}) ${hot}`)
            .run(...args);
          if (
            scalar(staging, `SELECT COUNT(*) FROM (${hot} INTERSECT ${cold})`, [
              ...args,
              ...args,
            ]) !== count ||
            scalar(staging, `SELECT COUNT(*) FROM (${hot} EXCEPT ${cold})`, [...args, ...args]) !==
              0
          ) {
            throw new Error(
              `Archive copy verification failed for ${table.name}; batch rolled back`,
            );
          }
        }
        for (const table of selected.tables) {
          const where = table.predicate(batch.map(() => "?").join(","));
          const args = where.match(/\?/g)!.map((_, index) => batch[index % batch.length]!);
          staging.prepare(`DELETE FROM main.${quote(table.name)} WHERE ${where}`).run(...args);
        }
        staging.exec("COMMIT");
      } catch (error) {
        staging.exec("ROLLBACK");
        throw error;
      }
    }
    // Removing the last thread can lower MAX(sequence). Keep projection
    // verification aligned while sqlite_sequence retains the allocation watermark.
    staging.exec(`UPDATE orchestration_v2_projection_metadata SET last_sequence =
      (SELECT COALESCE(MAX(sequence), 0) FROM orchestration_events WHERE application_event_version = 2 AND aggregate_kind = 'thread')
      WHERE projection_name = 'thread-projections'`);
    integrity(staging, "cold");
    staging.exec("DETACH DATABASE cold; PRAGMA incremental_vacuum;");
    integrity(staging);
    staging.close();
    staging = undefined;
    await assertOffline(stateDir);
    // Publish without overwriting a path another process might have created.
    NodeFS.linkSync(databasePath, backupPath);
    NodeFS.renameSync(stagingPath, databasePath);
    return { ...result, backupPath, afterBytes: NodeFS.statSync(databasePath).size };
  } finally {
    staging?.close();
    source.close();
    // Failed candidates and partially populated archives are retained for recovery.
    // The original remains authoritative until the final atomic rename.
  }
};

export const layer = Layer.sync(DatabaseArchive, () =>
  DatabaseArchive.of({
    run: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return yield* Effect.tryPromise({
          try: () => runArchive(input, now),
          catch: (cause) =>
            new DatabaseArchiveError({
              message:
                cause instanceof Error ? cause.message : "Offline archive failed; files retained",
              cause,
            }),
        });
      }),
  }),
);
