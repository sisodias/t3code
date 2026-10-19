// @effect-diagnostics nodeBuiltinImport:off -- command ids from node:crypto, like the other siso server files.
import * as NodeCrypto from "node:crypto";

import { CommandId, MessageId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { sisoSeatThreadIds } from "./seatThreads.ts";

/** SISO: an owner seat left idle compacts itself, so its next message starts on a small context (Shaan, 16 Oct: "if
    they haven't been messaged for an hour they auto compact because I'm looking at AgentBase and he's on 14% context
    after yesterday"). Claude Code's own idle compaction (2.1.299) only runs in its terminal UI, not under the SDK
    SISO Code drives. A seat whose latest run ended over IDLE_FOR ago, with nothing queued or running, whose last
    reported context is at least MIN_TOKENS, gets a native `/compact` turn: provider maintenance, the same as typing
    /compact. Never a running turn, never Agent Zero's thread (Shaan compacts it himself), and once per idle spell (a
    compact run is the latest run until a real message comes). The compact run would make a read seat look unread in
    the org tree, so when it finishes a read seat is marked visited again; an unread reply stays unread. */

const IDLE_FOR = Duration.minutes(60);
/** 100K tokens: Shaan's case was 144K of a 1M window (14%), so a percentage like 40% would never fire. */
export const MIN_TOKENS = 100_000;
/** Compactions started per sweep, so the first sweep after an install does not fire every seat at once. */
const PER_SWEEP = 2;
const AGENT_ZERO_THREAD = "2233dd6b-bf45-4985-b462-4879c470babc";
const MESSAGE_PREFIX = "message:siso-idle-compact:";

interface IdleSeat {
  readonly thread_id: string;
  readonly run_id: string;
  readonly used: number;
  readonly read: number;
}

/** Seat threads that are idle past `before`, not mid-anything, and heavy enough to compact. */
export const idleHeavySeats = Effect.fn("siso.idleCompact.idleHeavySeats")(function* (
  threadIds: ReadonlyArray<string>,
  before: string,
) {
  if (threadIds.length === 0) return [];
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<IdleSeat>`
    SELECT * FROM (
      SELECT r.thread_id, r.run_id,
        (SELECT json_extract(p.payload_json, '$.tokenUsage.usedTokens')
           FROM orchestration_v2_projection_provider_turns p
          WHERE p.thread_id = r.thread_id AND json_extract(p.payload_json, '$.tokenUsage.usedTokens') IS NOT NULL
          ORDER BY p.completed_at DESC LIMIT 1) AS used,
        COALESCE(json_extract(t.payload_json, '$.lastVisitedAt'), '') >= r.completed_at AS read
      FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
      WHERE r.thread_id IN ${sql.in(threadIds)}
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
        AND t.provider_instance_id IN ('claudeAgent', 'codex')
        AND r.requested_at = (SELECT MAX(x.requested_at) FROM orchestration_v2_projection_runs x WHERE x.thread_id = r.thread_id)
        AND r.status IN ('completed', 'interrupted', 'failed', 'cancelled')
        AND r.completed_at < ${before}
        AND COALESCE(json_extract(r.payload_json, '$.userMessageId'), '') NOT LIKE ${`${MESSAGE_PREFIX}%`}
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs x
          WHERE x.thread_id = r.thread_id AND x.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
        )
    )
    WHERE used >= ${MIN_TOKENS}
    ORDER BY used DESC
  `;
});

interface FinishedCompact {
  readonly thread_id: string;
  readonly completed_at: string;
}

/** Our compact runs that finished on a seat that was read before them, and which the compact made look unread. */
export const finishedCompactsOnReadSeats = Effect.fn("siso.idleCompact.finished")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<FinishedCompact>`
    SELECT r.thread_id, r.completed_at
    FROM orchestration_v2_projection_runs r
    JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
    WHERE substr(json_extract(r.payload_json, '$.userMessageId'), 1, 26) = ${MESSAGE_PREFIX}
      AND json_extract(r.payload_json, '$.userMessageId') LIKE ${`${MESSAGE_PREFIX}%:read`}
      AND r.completed_at IS NOT NULL
      AND r.requested_at = (SELECT MAX(x.requested_at) FROM orchestration_v2_projection_runs x WHERE x.thread_id = r.thread_id)
      AND COALESCE(json_extract(t.payload_json, '$.lastVisitedAt'), '') < r.completed_at
  `;
});

const sweep = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  for (const done of yield* finishedCompactsOnReadSeats()) {
    yield* threads.dispatch({
      type: "thread.visit",
      commandId: CommandId.make(`server:siso-idle-compact-visit:${NodeCrypto.randomUUID()}`),
      threadId: ThreadId.make(done.thread_id),
      visitedAt: done.completed_at,
    });
  }
  const now = yield* DateTime.now;
  const before = DateTime.formatIso(DateTime.subtractDuration(now, IDLE_FOR));
  const seats = [...sisoSeatThreadIds()].filter((id) => id !== AGENT_ZERO_THREAD);
  for (const seat of (yield* idleHeavySeats(seats, before)).slice(0, PER_SWEEP)) {
    const messageId = MessageId.make(
      `${MESSAGE_PREFIX}${seat.run_id}:${seat.read ? "read" : "unread"}`,
    );
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(
          `server:siso-idle-compact:${seat.run_id}:${NodeCrypto.randomUUID()}`,
        ),
        threadId: ThreadId.make(seat.thread_id),
        messageId,
        text: "/compact",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.tap(() =>
          Effect.logInfo("siso: compacting an idle seat", {
            threadId: seat.thread_id,
            usedTokens: seat.used,
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("siso: could not compact an idle seat", {
            threadId: seat.thread_id,
            cause,
          }),
        ),
      );
  }
});

/** Run forked after each server start; checks every five minutes. */
export const sisoIdleCompact = sweep.pipe(
  Effect.catchCause((cause) => Effect.logWarning("siso: idle-compact sweep failed", { cause })),
  Effect.repeat(Schedule.spaced("5 minutes")),
  Effect.asVoid,
);
