import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** SISO: a schedule does not stack ticks behind its own unsent tick (Shaan, 20 Oct: "the messages just get queued
    not auto sent in"). A 15-minute task on a Codex thread whose turns ran for hours left 28 "continue" ticks queued,
    each delivered long after it was due. While an earlier tick of the same task still waits in the thread's queue,
    the next tick adds nothing that one does not already say, so the schedule moves on without sending. */
export const hasQueuedTick = Effect.fn("siso.hasQueuedTick")(function* (
  threadId: string,
  taskId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const prefix = `scheduled-task-message:${taskId}:`;
  const rows = yield* sql<{ readonly found: number }>`
    SELECT 1 AS found
    FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId}
      AND status = 'queued'
      AND substr(json_extract(payload_json, '$.userMessageId'), 1, ${prefix.length}) = ${prefix}
    LIMIT 1
  `;
  return rows.length > 0;
});
