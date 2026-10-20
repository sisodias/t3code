import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { hasQueuedTick } from "./scheduledTickBacklog.ts";

const insertRun = (ordinal: number, status: string, userMessageId: string, threadId = "thread:a") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: `run:${threadId}:${ordinal}`,
      thread_id: threadId,
      ordinal,
      provider: "codex",
      provider_thread_id: null,
      status,
      requested_at: "2026-10-20T10:00:00.000Z",
      completed_at: null,
      payload_json: JSON.stringify({ userMessageId }),
    })}`;
  });

it.effect("finds only this task's tick still waiting in this thread's queue", () =>
  Effect.gen(function* () {
    yield* insertRun(1, "completed", "scheduled-task-message:task:qa:1:scheduled");
    yield* insertRun(2, "running", "scheduled-task-message:task:qa:2:scheduled");
    yield* insertRun(3, "queued", "scheduled-task-message:task:qa-other:3:scheduled");
    yield* insertRun(4, "queued", "message:from-agent-zero");
    assert.isFalse(yield* hasQueuedTick("thread:a", "task:qa"));

    yield* insertRun(5, "queued", "scheduled-task-message:task:qa:5:scheduled", "thread:b");
    assert.isFalse(yield* hasQueuedTick("thread:a", "task:qa"));

    yield* insertRun(6, "queued", "scheduled-task-message:task:qa:6:scheduled");
    assert.isTrue(yield* hasQueuedTick("thread:a", "task:qa"));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
