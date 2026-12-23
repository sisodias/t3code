// oxlint-disable effecttsgo/node-builtin-import -- zstd runs on Node's worker pool, and ssh needs a plain pipe.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeZlib from "node:zlib";
import type { OrchestrationV2DomainEvent, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import * as ServerConfig from "../config.ts";
import { EVENT_LOG_PRUNED_THROUGH } from "../persistence/OrchestrationEventStore.ts";

export class ThreadArchiveError extends Schema.TaggedError<ThreadArchiveError>()(
  "ThreadArchiveError",
  {
    operation: Schema.String,
    threadId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Thread archive: ${this.operation}${this.threadId === undefined ? "" : ` (${this.threadId})`}.`;
  }
}

export interface ThreadArchiveShape {
  /**
   * Moves the turn items, nodes and events of long-settled threads to the archive. A thread's
   * rows leave only after its file has been written, read back and matched.
   */
  readonly run: (
    betweenPages?: Effect.Effect<void>,
  ) => Effect.Effect<{ readonly archived: number; readonly removedRows: number }>;
  /** Puts an archived thread's rows back. Does nothing when they are live. */
  readonly ensureLive: (threadId: ThreadId) => Effect.Effect<void, ThreadArchiveError>;
  /** What the thread list counts for an archived thread; undefined when its rows are live. */
  readonly itemCount: (threadId: string) => number | undefined;
  /**
   * The archived threads these events write into, to restore first. Synchronous, so a write to a
   * live thread takes no extra step. Thread settings need no history.
   */
  readonly archivedTargets: (
    events: ReadonlyArray<OrchestrationV2DomainEvent>,
  ) => ReadonlyArray<ThreadId>;
}

/** Inert unless the server's database layer provides it, so in-memory stores never archive. */
export const ThreadArchive = Context.Reference<ThreadArchiveShape>(
  "t3/orchestration-v2/ThreadArchive",
  {
    defaultValue: () => ({
      run: () => Effect.succeed({ archived: 0, removedRows: 0 }),
      ensureLive: () => Effect.void,
      itemCount: () => undefined,
      archivedTargets: () => [],
    }),
  },
);

const DEFAULT_TARGET = "/Volumes/SISO-STORAGE-VAULT/archives/t3-threads";
const DEFAULT_DAYS = 30;
const PAGE_SIZE = 50;
const SSH_TIMEOUT_MS = 10 * 60_000;
// Restored in this order: an item is read through its position.
const RESTORED_TABLES = [
  "orchestration_v2_turn_item_positions",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_nodes",
] as const;
// The thread list reads these from any thread, archived or not. They are a handful of rows.
const LISTED_ITEM_TYPES = ["error", "run_interrupt_request"];

const Settings = Schema.fromJsonString(
  Schema.Struct({
    /** A folder that already exists, or `ssh://[user@]host/absolute/folder`. */
    target: Schema.optional(Schema.String),
    days: Schema.optional(Schema.Int),
    enabled: Schema.optional(Schema.Boolean),
  }),
);
const decodeSettings = Schema.decodeUnknownEffect(Settings);
const encodeLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const ArchiveLine = Schema.Struct({
  table: Schema.String,
  row: Schema.Record(Schema.String, Schema.Unknown),
});
const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(ArchiveLine));

type Row = Record<string, unknown>;
interface IndexRow {
  readonly state: "archived" | "restoring" | "live";
  readonly target: string;
  readonly file: string;
  readonly sha256: string;
}

interface Store {
  /** Never replaces a file: an existing name fails. */
  readonly put: (file: string, bytes: Uint8Array) => Promise<void>;
  readonly get: (file: string) => Promise<Uint8Array>;
}

const folderStore = (root: string): Store => ({
  put: async (file, bytes) => {
    // The root must exist already: an unmounted volume must never become a folder on this disk.
    if (!(await NodeFSP.stat(root)).isDirectory()) throw new Error(`${root} is not a folder`);
    const target = NodePath.join(root, file);
    await NodeFSP.mkdir(NodePath.dirname(target), { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    const partial = `${target}.${NodeCrypto.randomUUID()}.partial`;
    try {
      const handle = await NodeFSP.open(partial, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await NodeFSP.link(partial, target);
    } finally {
      await NodeFSP.rm(partial, { force: true });
    }
  },
  get: (file) => NodeFSP.readFile(NodePath.join(root, file)),
});

const SSH_TARGET = /^ssh:\/\/((?:[\w.-]+@)?[\w][\w.-]*)(\/[\w./-]+)$/;

const sshStore = (host: string, root: string): Store => {
  const run = (script: string, input?: Uint8Array) =>
    new Promise<Uint8Array>((resolve, reject) => {
      const child = NodeChildProcess.spawn(
        "ssh",
        ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, script],
        { stdio: ["pipe", "pipe", "pipe"], timeout: SSH_TIMEOUT_MS },
      );
      const output: Array<Buffer> = [];
      let errors = "";
      child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => {
        errors = (errors + chunk.toString("utf8")).slice(-2000);
      });
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0
          ? resolve(Buffer.concat(output))
          : reject(new Error(`ssh ${host} exited ${code}: ${errors.trim()}`)),
      );
      // A remote that fails early closes the pipe; its exit code is the error to report.
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  return {
    put: async (file, bytes) => {
      const partial = `${file}.${NodeCrypto.randomUUID()}.partial`;
      await run(
        [
          "set -e",
          "umask 077",
          `cd '${root}'`,
          `mkdir -p '${NodePath.posix.dirname(file)}'`,
          `trap "rm -f '${partial}'" EXIT`,
          `cat > '${partial}'`,
          "sync",
          `ln '${partial}' '${file}'`,
        ].join("\n"),
        bytes,
      );
    },
    get: (file) => run(`cat '${root}/${file}'`),
  };
};

const openStore = (target: string): Store | undefined => {
  if (NodePath.isAbsolute(target)) return folderStore(target);
  const ssh = SSH_TARGET.exec(target);
  return ssh ? sshStore(ssh[1]!, ssh[2]!) : undefined;
};

const safeName = (value: string) => value.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "_");

async function* splitLines(chunks: AsyncIterable<Buffer>) {
  let pending: Array<Buffer> = [];
  for await (const chunk of chunks) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      yield Buffer.concat([...pending, chunk.subarray(start, end)]).toString("utf8");
      pending = [];
      start = end + 1;
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  }
  if (pending.length > 0) throw new Error("The archive ends in the middle of a row");
}

const decompressed = (bytes: Uint8Array): AsyncIterable<Buffer> => {
  const stream = NodeZlib.createZstdDecompress();
  // A cut-off file errors while the iterator reads; unheard, that error would end the server.
  stream.on("error", () => {});
  stream.end(bytes);
  return stream;
};

const contentHash = async (bytes: Uint8Array) => {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of decompressed(bytes)) hash.update(chunk);
  return hash.digest("hex");
};

export const layer: Layer.Layer<never, never, SqlClient.SqlClient | ServerConfig.ServerConfig> =
  Layer.effect(
    ThreadArchive,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const machine = safeName((yield* HostProcess.Hostname).replace(/\.(local|lan)$/i, ""));
      const settingsPath = NodePath.join(stateDir, "thread-archive.json");
      const locks = yield* KeyedLock.make<string>();
      // Threads whose rows may be in the archive. The table decides; this only skips the lookup.
      const archived = new Map<string, number>();

      // Created here, not by a numbered migration, so upstream's migration numbers stay upstream's.
      const createIndex = sql`
      CREATE TABLE IF NOT EXISTS siso_thread_archives (
        thread_id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        target TEXT NOT NULL,
        file TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        item_count INTEGER NOT NULL,
        archived_at TEXT NOT NULL,
        restored_at TEXT
      )
    `;
      yield* Effect.gen(function* () {
        const table = yield* sql`
        SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'siso_thread_archives'
      `;
        if (table.length === 0) return;
        const rows = yield* sql<{ readonly thread_id: string; readonly item_count: number }>`
        SELECT thread_id, item_count FROM siso_thread_archives WHERE state <> 'live'
      `;
        for (const row of rows) archived.set(row.thread_id, row.item_count);
      }).pipe(Effect.orDie);

      const readSettings = Effect.gen(function* () {
        const text = yield* Effect.tryPromise({
          try: () =>
            NodeFSP.readFile(settingsPath, "utf8").catch((error) => {
              if (error.code === "ENOENT") return "{}";
              throw error;
            }),
          catch: (cause) =>
            new ThreadArchiveError({ operation: "read thread-archive.json", cause }),
        });
        const settings = yield* decodeSettings(text).pipe(
          Effect.mapError(
            (cause) => new ThreadArchiveError({ operation: "read thread-archive.json", cause }),
          ),
        );
        const days = settings.days ?? DEFAULT_DAYS;
        const target = settings.target ?? DEFAULT_TARGET;
        const store = openStore(target);
        if (store === undefined || days < 1 || days > 3650) {
          return yield* new ThreadArchiveError({
            operation: "use the target in thread-archive.json",
          });
        }
        if (settings.enabled === false) return undefined;
        // Only the default may be absent: machines without the vault keep everything.
        if (settings.target === undefined) {
          const present = yield* Effect.promise(() =>
            NodeFSP.stat(target).then(
              (stat) => stat.isDirectory(),
              // Present but refused, as macOS does without disk access: go on, so the pass says so.
              (error) => error.code !== "ENOENT",
            ),
          );
          if (!present) return undefined;
        }
        return { days, target, store };
      });

      const field = (path: string) => sql`json_extract(t.payload_json, ${path})`;
      // Reads the thread row alone, so listing candidates stays cheap on a large database.
      const settled = (cutoff: string) => sql`
      t.deleted_at IS NULL
      AND t.updated_at < ${cutoff}
      AND (t.archived_at < ${cutoff} OR ${field("$.settledAt")} < ${cutoff})
      AND ${field("$.pinnedAt")} IS NULL
      AND ${field("$.snoozedUntil")} IS NULL
      AND ${field("$.settledOverride")} IS NOT 'active'
      AND coalesce(${field("$.handoff.state")}, '') NOT IN ('pending', 'departing')
    `;
      const eligible = (cutoff: string) => sql`
      ${settled(cutoff)}
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
        WHERE thread_id = t.thread_id
          AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting'))
      -- A tool or to-do list left "running" by a run that ended is a stale status, and the check
      -- above says every run ended. One waiting for an answer, or outside any run, still counts.
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_nodes AS node
        WHERE node.thread_id = t.thread_id
          AND node.status IN ('pending', 'starting', 'running', 'waiting')
          AND (node.status = 'waiting' OR NOT EXISTS (SELECT 1
            FROM orchestration_v2_projection_runs WHERE run_id = node.run_id)))
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items
        WHERE thread_id = t.thread_id AND status = 'waiting')
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_turns
        WHERE thread_id = t.thread_id AND status IN ('starting', 'running', 'waiting'))
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests
        WHERE thread_id = t.thread_id AND status IN ('pending', 'waiting'))
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_threads
        WHERE thread_id = t.thread_id
          AND json_array_length(payload_json, '$.pendingBackgroundTasks') > 0)
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox
        WHERE thread_id = t.thread_id AND status IN ('pending', 'running'))
      -- Its own subagents, or a live parent still waiting on it as one.
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents
        WHERE (thread_id = t.thread_id OR child_thread_id = t.thread_id)
          AND status IN ('idle', 'pending', 'starting', 'running', 'waiting'))
      -- A run fork shows its source's rows without copying them.
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_threads AS fork
        WHERE fork.deleted_at IS NULL
          AND (CASE WHEN json_valid(fork.payload_json)
            THEN json_extract(fork.payload_json, '$.forkedFrom.type') END) = 'run'
          AND (CASE WHEN json_valid(fork.payload_json)
            THEN json_extract(fork.payload_json, '$.forkedFrom.threadId') END) = t.thread_id)
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_context_transfers
        WHERE source_thread_id = t.thread_id AND status = 'pending')
      -- The legacy importer would import a missing row again.
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_legacy_imports
        WHERE thread_id = t.thread_id)
    `;

      // Changes whenever a row of the thread is added, removed or rewritten to another length.
      const fingerprint = (threadId: string) => sql<{ readonly value: string }>`
      SELECT (SELECT updated_at FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId})
        || '/' || (SELECT count(*) || ',' || total(octet_length(payload_json))
          || ',' || coalesce(max(updated_at), '')
          FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId})
        || '/' || (SELECT count(*) || ',' || total(octet_length(payload_json))
          FROM orchestration_v2_projection_nodes WHERE thread_id = ${threadId})
        || '/' || (SELECT count(*) || ',' || total(ordinal)
          FROM orchestration_v2_turn_item_positions WHERE thread_id = ${threadId})
        || '/' || (SELECT coalesce(max(sequence), 0) FROM orchestration_events
          WHERE application_event_version = 2 AND aggregate_kind = 'thread'
            AND stream_id = ${threadId})
        AS value
    `;

      // The thread list's own count (ProjectionStore), taken while the rows it reads are here.
      const listedItemCount = (threadId: string) => sql<{ readonly item_count: number }>`
        SELECT totals.item_count - COALESCE((
            SELECT SUM(CASE WHEN r.status = 'rolled_back' THEN counts.item_count
              WHEN r.status <> 'queued'
                AND json_extract(r.payload_json, '$.startedAt') IS NOT NULL THEN 0
              ELSE (
                SELECT COUNT(*) FROM orchestration_v2_projection_turn_items AS held
                WHERE held.thread_id = r.thread_id AND held.run_id = r.run_id
                  AND held.type = 'user_message'
                  AND json_extract(held.payload_json, '$.inputIntent') = 'queued_turn'
              ) END)
            FROM orchestration_v2_projection_runs AS r
            JOIN orchestration_v2_projection_turn_item_counts AS counts
              ON counts.thread_id = r.thread_id AND counts.run_key = r.run_id
            WHERE r.thread_id = totals.thread_id
              AND r.status IN ('rolled_back', 'queued', 'cancelled')
          ), 0) AS item_count
        FROM orchestration_v2_projection_thread_item_counts AS totals
        WHERE totals.thread_id = ${threadId}
      `;

      const readIndex = (threadId: string) =>
        sql<IndexRow>`
        SELECT state, target, file, sha256 FROM siso_thread_archives WHERE thread_id = ${threadId}
      `.pipe(Effect.map((rows) => rows[0]));

      const pack = Effect.fnUntraced(function* (
        threadId: string,
        betweenPages: Effect.Effect<void>,
      ) {
        const compressor = NodeZlib.createZstdCompress({
          params: { [NodeZlib.constants.ZSTD_c_compressionLevel]: 10 },
        });
        const chunks: Array<Buffer> = [];
        const hash = NodeCrypto.createHash("sha256");
        compressor.on("data", (chunk: Buffer) => chunks.push(chunk));
        const finished = NodeStreamPromises.finished(compressor);
        // Handled where it is awaited; a failure before that must not be unhandled.
        finished.catch(() => {});
        const write = (table: string, row: Row) =>
          Effect.promise(async () => {
            const line = `${encodeLine({ table, row })}\n`;
            hash.update(line);
            if (!compressor.write(line)) {
              await new Promise<void>((resolve) => compressor.once("drain", resolve));
            }
          });
        const copy = Effect.fnUntraced(function* (table: string, where: "thread" | "stream") {
          const ids = yield* sql<{ readonly id: number }>`
          SELECT rowid AS id FROM ${sql(table)}
          WHERE ${
            where === "thread"
              ? sql`thread_id = ${threadId}`
              : sql`application_event_version = 2 AND aggregate_kind = 'thread'
                  AND stream_id = ${threadId}`
          }
          ORDER BY rowid
        `.pipe(NodeSqliteClient.readOnly);
          for (let start = 0; start < ids.length; start += PAGE_SIZE) {
            const page = ids.slice(start, start + PAGE_SIZE).map((row) => row.id);
            const rows = yield* sql<Row>`
            SELECT * FROM ${sql(table)} WHERE rowid IN ${sql.in(page)} ORDER BY rowid
          `.pipe(NodeSqliteClient.readOnly);
            for (const row of rows) yield* write(table, row);
            yield* betweenPages;
          }
        });
        // The thread's own row comes first, so a file explains itself without T3.
        yield* copy("orchestration_v2_projection_threads", "thread");
        for (const table of RESTORED_TABLES) yield* copy(table, "thread");
        yield* copy("orchestration_events", "stream");
        compressor.end();
        yield* Effect.promise(() => finished);
        return { bytes: Buffer.concat(chunks), sha256: hash.digest("hex") };
      });

      /** Deletes in small commits. Each one checks that the thread is still archived. */
      const removeRows = Effect.fnUntraced(function* (
        threadId: string,
        betweenPages: Effect.Effect<void>,
      ) {
        let removed = 0;
        const stillArchived = sql`EXISTS (SELECT 1 FROM siso_thread_archives
        WHERE thread_id = ${threadId} AND state = 'archived')`;
        const drain = Effect.fnUntraced(function* (table: string, rows: Statement.Fragment) {
          for (;;) {
            const deleted = yield* sql`
            DELETE FROM ${sql(table)} WHERE rowid IN (${rows}) AND ${stillArchived} RETURNING 1 AS n
          `;
            removed += deleted.length;
            yield* Effect.yieldNow;
            yield* betweenPages;
            if (deleted.length < PAGE_SIZE) return;
          }
        });
        yield* drain(
          "orchestration_v2_projection_turn_items",
          sql`SELECT rowid FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND type NOT IN ${sql.in(LISTED_ITEM_TYPES)}
          LIMIT ${PAGE_SIZE}`,
        );
        for (const table of [
          "orchestration_v2_turn_item_positions",
          "orchestration_v2_projection_nodes",
        ]) {
          yield* drain(
            table,
            sql`SELECT rowid FROM ${sql(table)} WHERE thread_id = ${threadId} LIMIT ${PAGE_SIZE}`,
          );
        }
        // Keeps what the event pruner keeps for any stream, and only below its published boundary,
        // so a resuming client never sees a gap. Newest first: a row goes before one it borrows from.
        yield* drain(
          "orchestration_events",
          sql`SELECT event.sequence FROM orchestration_events AS event
            INDEXED BY idx_orchestration_events_agent_stream_sequence
          WHERE event.application_event_version = 2 AND event.aggregate_kind = 'thread'
            AND event.stream_id = ${threadId}
            AND event.event_type <> 'thread.created'
            AND NOT (event.event_type = 'run.updated'
              AND json_extract(event.payload_json, '$.status') = 'running')
            AND event.sequence <= (SELECT last_sequence FROM orchestration_v2_projection_metadata
              WHERE projection_name = ${EVENT_LOG_PRUNED_THROUGH})
            AND event.sequence < (SELECT max(sequence) FROM orchestration_events
              WHERE application_event_version = 2 AND aggregate_kind = 'thread'
                AND stream_id = ${threadId})
            AND event.sequence IS NOT (SELECT json_extract(payload_json, '$.promptSequence')
              FROM orchestration_events
              WHERE application_event_version = 2 AND aggregate_kind = 'thread'
                AND stream_id = ${threadId}
              ORDER BY sequence DESC LIMIT 1)
          ORDER BY event.sequence DESC LIMIT ${PAGE_SIZE}`,
        );
        return removed;
      });

      const archiveThread = Effect.fn("ThreadArchive.archiveThread")(function* (
        threadId: string,
        cutoff: string,
        settings: { readonly target: string; readonly store: Store },
        betweenPages: Effect.Effect<void>,
      ) {
        const candidate = yield* sql`
          SELECT 1 FROM orchestration_v2_projection_threads AS t
          WHERE t.thread_id = ${threadId} AND ${eligible(cutoff)}
            AND (EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items
                WHERE thread_id = t.thread_id AND type NOT IN ${sql.in(LISTED_ITEM_TYPES)})
              OR EXISTS (SELECT 1 FROM orchestration_v2_projection_nodes
                WHERE thread_id = t.thread_id))
        `.pipe(NodeSqliteClient.readOnly);
        yield* betweenPages;
        if (candidate.length === 0) return false;
        const before = (yield* fingerprint(threadId).pipe(NodeSqliteClient.readOnly))[0]?.value;
        const { bytes, sha256 } = yield* pack(threadId, betweenPages);
        const now = yield* DateTime.now;
        const digest = NodeCrypto.createHash("sha256").update(threadId).digest("hex").slice(0, 12);
        const file = `${machine}/${safeName(threadId).slice(0, 80)}-${digest}-${DateTime.toEpochMillis(now)}.jsonl.zst`;
        yield* Effect.tryPromise({
          try: async () => {
            await settings.store.put(file, bytes);
            if ((await contentHash(await settings.store.get(file))) !== sha256) {
              throw new Error("The archive read back different rows");
            }
          },
          catch: (cause) =>
            new ThreadArchiveError({ operation: "write and read back", threadId, cause }),
        });
        const committed = yield* locks.withLock(
          threadId,
          Effect.suspend(() => {
            // Set first: a reader that starts during the commit waits on the lock, then restores.
            archived.set(threadId, 0);
            return sql.withTransaction(
              Effect.gen(function* () {
                const [current] = yield* fingerprint(threadId);
                const still = yield* sql`
                SELECT 1 FROM orchestration_v2_projection_threads AS t
                WHERE t.thread_id = ${threadId} AND ${eligible(cutoff)}
              `;
                if (still.length === 0 || current?.value !== before) return false;
                const itemCount = (yield* listedItemCount(threadId))[0]?.item_count ?? 0;
                yield* sql`
                INSERT INTO siso_thread_archives (
                  thread_id, state, target, file, sha256, item_count, archived_at, restored_at
                ) VALUES (
                  ${threadId}, 'archived', ${settings.target}, ${file}, ${sha256},
                  ${itemCount}, ${DateTime.formatIso(now)}, NULL
                )
                ON CONFLICT (thread_id) DO UPDATE SET
                  state = excluded.state, target = excluded.target, file = excluded.file,
                  sha256 = excluded.sha256, item_count = excluded.item_count,
                  archived_at = excluded.archived_at, restored_at = NULL
              `;
                archived.set(threadId, itemCount);
                return true;
              }),
            );
          }).pipe(
            Effect.tap((done) => Effect.sync(() => void (done || archived.delete(threadId)))),
            Effect.onError(() => Effect.sync(() => archived.delete(threadId))),
          ),
        );
        return committed;
      });

      const restore = Effect.fn("ThreadArchive.restore")(function* (threadId: string) {
        const entry = yield* readIndex(threadId);
        if (entry !== undefined && entry.state !== "live") {
          const store = openStore(entry.target);
          if (store === undefined) {
            return yield* new ThreadArchiveError({
              operation: "open the archive target",
              threadId,
            });
          }
          const bytes = yield* Effect.tryPromise({
            try: async () => {
              const read = await store.get(entry.file);
              if ((await contentHash(read)) !== entry.sha256) {
                throw new Error(`${entry.file} does not match its checksum`);
              }
              return read;
            },
            catch: (cause) =>
              new ThreadArchiveError({
                operation: `read ${entry.file} from ${entry.target}`,
                threadId,
                cause,
              }),
          });
          // Stops a removal still in progress. A crash from here on restores again on the next read.
          yield* sql`
          UPDATE siso_thread_archives SET state = 'restoring' WHERE thread_id = ${threadId}
        `;
          const columns = new Map<string, ReadonlySet<string>>();
          for (const table of RESTORED_TABLES) {
            const info = yield* sql<{ readonly name: string }>`
            SELECT name FROM pragma_table_info(${table})
          `;
            columns.set(table, new Set(info.map((column) => column.name)));
          }
          const insert = (table: string, rows: ReadonlyArray<Row>) =>
            !Arr.isReadonlyArrayNonEmpty(rows)
              ? Effect.void
              : sql`INSERT OR IGNORE INTO ${sql(table)} ${sql.insert(rows)}`;
          const lines = splitLines(decompressed(bytes));
          let table = "";
          let batch: Array<Row> = [];
          for (;;) {
            const next = yield* Effect.tryPromise({
              try: () => lines.next(),
              catch: (cause) =>
                new ThreadArchiveError({ operation: `unpack ${entry.file}`, threadId, cause }),
            });
            const line = next.done ? undefined : decodeLine(next.value);
            if (line === undefined || line.table !== table || batch.length === PAGE_SIZE) {
              yield* insert(table, batch);
              batch = [];
              table = line?.table ?? "";
            }
            if (line === undefined) break;
            // Events stay in the file: they are older than any client can replay from.
            const known = columns.get(line.table);
            if (known === undefined) continue;
            // A column a later T3 dropped has nowhere to go; one it added takes its default.
            batch.push(
              Object.fromEntries(Object.entries(line.row).filter(([name]) => known.has(name))),
            );
          }
          yield* sql`
          UPDATE siso_thread_archives
          SET state = 'live', restored_at = ${DateTime.formatIso(yield* DateTime.now)}
          WHERE thread_id = ${threadId}
        `;
          yield* Effect.logInfo("Restored an archived thread", { threadId, file: entry.file });
        }
        // An enclosing transaction can still roll the rows back, so keep asking the table until then.
        if (Option.isNone(yield* Effect.serviceOption(sql.transactionService))) {
          archived.delete(threadId);
        }
      });

      const ensureLive: ThreadArchiveShape["ensureLive"] = (threadId) =>
        Effect.suspend(() =>
          archived.has(threadId)
            ? locks
                .withLock(
                  threadId,
                  Effect.suspend(() => (archived.has(threadId) ? restore(threadId) : Effect.void)),
                )
                .pipe(
                  Effect.catchTags({
                    SqlError: (cause) =>
                      Effect.fail(
                        new ThreadArchiveError({ operation: "restore rows", threadId, cause }),
                      ),
                  }),
                )
            : Effect.void,
        );

      const run = Effect.fn("ThreadArchive.run")(
        function* (betweenPages: Effect.Effect<void> = Effect.void) {
          const settings = yield* readSettings;
          if (settings === undefined) return { archived: 0, removedRows: 0 };
          yield* createIndex;
          let archivedCount = 0;
          let removedRows = 0;
          // Finish what a stopped pass left behind.
          const unfinished = yield* sql<{ readonly thread_id: ThreadId; readonly state: string }>`
          SELECT thread_id, state FROM siso_thread_archives AS entry
          WHERE state = 'restoring' OR (state = 'archived' AND (
            EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items
              WHERE thread_id = entry.thread_id AND type NOT IN ${sql.in(LISTED_ITEM_TYPES)})
            OR EXISTS (SELECT 1 FROM orchestration_v2_turn_item_positions
              WHERE thread_id = entry.thread_id)
            OR EXISTS (SELECT 1 FROM orchestration_v2_projection_nodes
              WHERE thread_id = entry.thread_id)))
        `.pipe(NodeSqliteClient.readOnly);
          for (const entry of unfinished) {
            if (entry.state === "restoring") yield* ensureLive(entry.thread_id);
            else removedRows += yield* removeRows(entry.thread_id, betweenPages);
          }

          const cutoff = DateTime.formatIso(
            DateTime.subtract(yield* DateTime.now, { days: settings.days }),
          );
          // A thread someone reopened stays for another full period.
          const threads = yield* sql<{ readonly thread_id: string }>`
          SELECT t.thread_id FROM orchestration_v2_projection_threads AS t
          WHERE ${settled(cutoff)}
            AND NOT EXISTS (SELECT 1 FROM siso_thread_archives AS entry
              WHERE entry.thread_id = t.thread_id
                AND (entry.state <> 'live' OR entry.restored_at >= ${cutoff}))
          ORDER BY t.updated_at
        `.pipe(NodeSqliteClient.readOnly);
          for (const { thread_id: threadId } of threads) {
            if (!(yield* archiveThread(threadId, cutoff, settings, betweenPages))) continue;
            archivedCount += 1;
            removedRows += yield* removeRows(threadId, betweenPages);
          }
          return { archived: archivedCount, removedRows };
        },
        // The first failure ends the pass: an unreachable vault would fail every thread after it.
        Effect.catch((cause) =>
          Effect.logWarning("Thread archiving stopped; unarchived threads keep their rows", {
            cause,
          }).pipe(Effect.as({ archived: 0, removedRows: 0 })),
        ),
      );

      return {
        run,
        ensureLive,
        itemCount: (threadId) => archived.get(threadId),
        archivedTargets: (events) =>
          archived.size === 0
            ? []
            : events
                .filter(
                  (event) => archived.has(event.threadId) && !event.type.startsWith("thread."),
                )
                .map((event) => event.threadId),
      };
    }),
  );
