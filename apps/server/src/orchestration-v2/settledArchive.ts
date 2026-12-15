// oxlint-disable effecttsgo/node-builtin-import -- Node's native zstd codec runs on the worker pool.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";
import * as NodeUtil from "node:util";
import { OrchestrationV2TurnItemJson } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const compress = NodeUtil.promisify(NodeZlib.zstdCompress);
const decompress = NodeUtil.promisify(NodeZlib.zstdDecompress);
const maxBytes = 16 * 1024 * 1024;
const prefix = '{"t3Archive":';
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const parseRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const checksum = (raw: string) => NodeCrypto.createHash("sha256").update(raw).digest("hex");
const decodeChunk = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      threadId: Schema.String,
      t3Archive: Schema.Struct({
        version: Schema.Literal(1),
        projectId: Schema.String,
        bytes: Schema.Int,
        sha256: Schema.String,
        zstd: Schema.String,
      }),
    }),
  ),
);

class ArchiveError extends Schema.TaggedError<ArchiveError>()("ArchiveError", {
  cause: Schema.optional(Schema.Defect()),
}) {}

// A chunk lives in its owning projection row. The database, project, thread and item are its
// locator. No cross-project files to resolve, copy, orphan on rollback, or forget on erasure.
export const rehydrateItem = (json: string) =>
  !json.startsWith(prefix)
    ? Effect.succeed(json)
    : Effect.tryPromise({
        try: async () => {
          const { t3Archive, id, threadId } = decodeChunk(json);
          if (t3Archive.bytes <= 0 || t3Archive.bytes > maxBytes) throw new ArchiveError({});
          const bytes = await decompress(Buffer.from(t3Archive.zstd, "base64"), {
            maxOutputLength: t3Archive.bytes + 1,
          });
          const ndjson = bytes.toString("utf8");
          if (
            bytes.length !== t3Archive.bytes + 1 ||
            !ndjson.endsWith("\n") ||
            checksum(encodeJson([t3Archive.projectId, threadId, id]) + ndjson) !== t3Archive.sha256
          )
            throw new ArchiveError({});
          const payload = ndjson.slice(0, -1);
          const item = parseRecord(payload);
          if (item.id !== id || item.threadId !== threadId) throw new ArchiveError({});
          return payload;
        },
        catch: (cause) => new ArchiveError({ cause }),
      });

const archiveItem = Effect.fn("SettledArchive.archiveItem")(function* (
  projectId: string,
  threadId: string,
  id: string,
  json: string,
) {
  const item = yield* decode(json);
  if (item.threadId !== threadId || item.id !== id || /[\r\n]/.test(json)) return;
  const ndjson = json + "\n";
  const encoded = yield* Effect.tryPromise({
    try: () => compress(ndjson),
    catch: (cause) => new ArchiveError({ cause }),
  });
  const { output: _output, ...metadata } = parseRecord(json);
  if ("t3Archive" in metadata) return;
  const chunk = encodeJson({
    t3Archive: {
      version: 1,
      projectId,
      bytes: Buffer.byteLength(json),
      sha256: checksum(encodeJson([projectId, threadId, id]) + ndjson),
      zstd: encoded.toString("base64"),
    },
    ...metadata,
  });
  if (Buffer.byteLength(chunk) >= Buffer.byteLength(json)) return;
  const restored = yield* rehydrateItem(chunk);
  if (restored !== json) return yield* new ArchiveError({});
  yield* decode(restored);
  return chunk;
});

export const maintainSettledArchive = Effect.fn("SettledArchive.maintain")(function* (
  mode: "archive" | "restore",
  days = 30,
  betweenPages: Effect.Effect<void> = Effect.void,
) {
  if (!Number.isSafeInteger(days) || days < 1 || days > 3650) return yield* new ArchiveError({});
  const sql = yield* SqlClient.SqlClient;
  const cutoff = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days }));
  const eligible =
    mode === "restore"
      ? sql`1`
      : sql`
    t.deleted_at IS NULL AND t.updated_at < ${cutoff}
    AND julianday(json_extract(t.payload_json, '$.settledAt')) < julianday(${cutoff})
    AND json_extract(t.payload_json,'$.pinnedAt') IS NULL
    AND json_extract(t.payload_json,'$.settledOverride') IS NOT 'active'
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
      WHERE thread_id=t.thread_id AND status IN ('queued','preparing','starting','running','waiting'))
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_nodes
      WHERE thread_id=t.thread_id AND status IN ('pending','starting','running','waiting'))
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents
      WHERE thread_id=t.thread_id AND status IN ('pending','starting','running','waiting'))
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests
      WHERE thread_id=t.thread_id AND status IN ('pending','waiting'))
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_turns
      WHERE thread_id=t.thread_id AND status IN ('starting','running','waiting'))
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items
      WHERE thread_id=t.thread_id AND status IN ('pending','running','waiting'))
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_threads
      WHERE thread_id=t.thread_id AND json_array_length(payload_json,'$.pendingBackgroundTasks') > 0)
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox
      WHERE thread_id=t.thread_id AND status IN ('pending','running'))
  `;
  let cursor = 0;
  let changed = 0;
  const [bound] = yield* sql<{
    last: number;
  }>`SELECT MAX(rowid) AS last FROM orchestration_v2_projection_turn_items`;
  const last = bound?.last ?? 0;
  while (cursor < last) {
    const end = Math.min(cursor + 256, last);
    const candidates = yield* sql<{ rowid: number; project_id: string }>`
      SELECT i.rowid, t.project_id FROM orchestration_v2_projection_turn_items i
      CROSS JOIN orchestration_v2_projection_threads t ON t.thread_id=i.thread_id
      WHERE i.rowid > ${cursor} AND i.rowid <= ${end}
        AND i.type IN ('command_execution','dynamic_tool') AND i.inline_work_output=0
        AND ${
          mode === "restore"
            ? sql`substr(i.payload_json,1,13)=${prefix}`
            : sql`
          i.status='completed' AND i.updated_at < ${cutoff}
          AND octet_length(i.payload_json) BETWEEN 4096 AND ${maxBytes}
          AND substr(i.payload_json,1,13) != ${prefix}
          AND instr(i.payload_json,'preview_recording_stop')=0`
        }
        AND ${eligible}
    `.pipe(NodeSqliteClient.readOnly);
    for (const row of candidates) {
      const [current] = yield* sql<{
        payload_json: string;
        turn_item_id: string;
        thread_id: string;
      }>`
        SELECT payload_json, turn_item_id, thread_id FROM orchestration_v2_projection_turn_items
        WHERE rowid=${row.rowid}
      `.pipe(NodeSqliteClient.readOnly);
      if (!current) continue;
      const original = current.payload_json;
      if (mode === "restore") {
        const locator = yield* Effect.try({
          try: () => decodeChunk(original),
          catch: (cause) => new ArchiveError({ cause }),
        });
        if (
          locator.t3Archive.projectId !== row.project_id ||
          locator.threadId !== current.thread_id ||
          locator.id !== current.turn_item_id
        )
          return yield* new ArchiveError({});
      } else if (original.startsWith(prefix)) continue;
      const replacement =
        mode === "restore"
          ? yield* rehydrateItem(original)
          : yield* archiveItem(row.project_id, current.thread_id, current.turn_item_id, original);
      if (replacement === undefined || replacement === original) continue;
      yield* betweenPages;
      // Compression runs off the writer. Recheck ownership, settlement and bytes in the write.
      const updated = yield* sql`
        UPDATE orchestration_v2_projection_turn_items SET payload_json=${replacement}
        WHERE rowid=${row.rowid} AND payload_json=${original}
          AND thread_id=${current.thread_id} AND turn_item_id=${current.turn_item_id}
          AND EXISTS (SELECT 1 FROM orchestration_v2_projection_threads t
            WHERE t.thread_id=${current.thread_id} AND t.project_id=${row.project_id} AND ${eligible})
        RETURNING rowid
      `;
      changed += updated.length;
    }
    cursor = end;
    yield* betweenPages;
  }
  return changed;
});
