// @effect-diagnostics nodeBuiltinImport:off -- command ids from node:crypto, like the other siso server files.
import * as NodeCrypto from "node:crypto";

import { CommandId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/** SISO: a run the provider went quiet on is interrupted, so the message queued behind it starts (Agent Zero, 15 Oct:
    HALO run 160 sat "running" for 52 min after its last tool call finished, with Shaan's message queued behind it).
    Quiet means: status running, no turn item written for QUIET_FOR (or since it started), no item still running (a long
    command or a subagent is work, not silence) and no question waiting on the user. The interrupt is the same one the
    Stop button sends minus its queue hold, so the queue then promotes as usual. */

const QUIET_FOR = Duration.minutes(10);

interface QuietRun {
  readonly run_id: string;
  readonly thread_id: string;
  readonly project_id: string;
  readonly last_at: string;
}

export const quietRuns = Effect.fn("siso.stuckRunWatchdog.quietRuns")(function* (before: string) {
  const sql = yield* SqlClient.SqlClient;
  return yield* NodeSqliteClient.readOnly(sql<QuietRun>`
    SELECT r.run_id, r.thread_id, t.project_id,
      MAX(
        COALESCE(json_extract(r.payload_json, '$.startedAt'), r.requested_at),
        COALESCE((SELECT MAX(i.updated_at) FROM orchestration_v2_projection_turn_items i WHERE i.run_id = r.run_id), '')
      ) AS last_at
    FROM orchestration_v2_projection_runs r
    JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
    WHERE r.status = 'running'
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items i
        WHERE i.run_id = r.run_id AND i.status IN ('pending', 'running', 'waiting')
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runtime_requests q
        WHERE q.thread_id = r.thread_id AND q.status = 'pending'
      )
    GROUP BY r.run_id
    HAVING last_at < ${before}
  `);
});

const sweep = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const now = yield* DateTime.now;
  const before = DateTime.formatIso(DateTime.subtractDuration(now, QUIET_FOR));
  for (const run of yield* quietRuns(before)) {
    yield* threads
      .interruptThread({
        projectId: ProjectId.make(run.project_id),
        threadId: ThreadId.make(run.thread_id),
        runId: RunId.make(run.run_id),
        commandId: CommandId.make(`server:siso-stuck-run:${run.run_id}:${NodeCrypto.randomUUID()}`),
        reason: `No provider activity since ${run.last_at}; SISO Code stopped the stuck turn so the queue can run.`,
      })
      .pipe(
        Effect.tap(() =>
          Effect.logWarning("siso: interrupted a stuck run", {
            runId: run.run_id,
            lastAt: run.last_at,
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("siso: could not interrupt a stuck run", { runId: run.run_id, cause }),
        ),
      );
  }
});

/** Run forked after each server start; checks every minute. */
export const sisoStuckRunWatchdog = sweep.pipe(
  Effect.catchCause((cause) => Effect.logWarning("siso: stuck-run sweep failed", { cause })),
  Effect.repeat(Schedule.spaced("1 minute")),
  Effect.asVoid,
);
