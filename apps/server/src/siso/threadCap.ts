// @effect-diagnostics preferSchemaOverJson:off -- a string array handed to SQLite's json_each.
// @effect-diagnostics nodeBuiltinImport:off -- command ids from node:crypto, like the other siso server files.
import * as NodeCrypto from "node:crypto";

import { CommandId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { sisoSeatThreadIds } from "./seatThreads.ts";

/** SISO: the sidebar holds at most a thousand threads (Shaan, 20 Oct: "T3 doesn't show more than like a thousand
    threads ... afterwards it just removes them so they're not being auto loaded"). Every client loads every active
    thread's shell, and at 1,000+ threads the laptop's shell snapshot took four minutes. Past the cap, the threads
    touched longest ago are archived: they leave the shell and stay one click away in the archive, and archiving can
    be undone. Pinned threads, owner seats, Agent Zero and anything queued or running are never archived. */

export const THREAD_CAP = 1_000;
/** Archives per sweep, so a first sweep over a large backlog does not flood the event log. */
const PER_SWEEP = 200;
const AGENT_ZERO_THREAD = "2233dd6b-bf45-4985-b462-4879c470babc";

/** The oldest archivable active threads beyond `cap`, oldest first. */
export const threadsOverCap = Effect.fn("siso.threadCap.threadsOverCap")(function* (
  cap: number,
  keep: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const active = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count
    FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL AND json_extract(payload_json, '$.archivedAt') IS NULL
  `;
  const excess = (active[0]?.count ?? 0) - cap;
  if (excess <= 0) return [];
  const rows = yield* sql<{ readonly thread_id: string }>`
    SELECT t.thread_id
    FROM orchestration_v2_projection_threads t
    WHERE t.deleted_at IS NULL
      AND json_extract(t.payload_json, '$.archivedAt') IS NULL
      AND json_extract(t.payload_json, '$.pinnedAt') IS NULL
      AND t.thread_id NOT IN (SELECT value FROM json_each(${JSON.stringify(keep)}))
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs r
        WHERE r.thread_id = t.thread_id
          AND r.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
      )
    ORDER BY t.updated_at ASC, t.thread_id ASC
    LIMIT ${Math.min(excess, PER_SWEEP)}
  `;
  return rows.map((row) => row.thread_id);
});

const sweep = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const keep = [...sisoSeatThreadIds(), AGENT_ZERO_THREAD];
  const over = yield* threadsOverCap(THREAD_CAP, keep);
  for (const threadId of over) {
    yield* threads
      .dispatch({
        type: "thread.archive",
        commandId: CommandId.make(`server:siso-thread-cap:${NodeCrypto.randomUUID()}`),
        threadId: ThreadId.make(threadId),
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("siso: could not archive a thread over the cap", { threadId, cause }),
        ),
      );
  }
  if (over.length > 0) {
    yield* Effect.logInfo("siso: archived the oldest threads over the cap", {
      archived: over.length,
      cap: THREAD_CAP,
    });
  }
});

/** Run forked after each server start; checks every hour. */
export const sisoThreadCap = sweep.pipe(
  Effect.catchCause((cause) => Effect.logWarning("siso: thread-cap sweep failed", { cause })),
  Effect.repeat(Schedule.spaced("1 hour")),
  Effect.asVoid,
);
