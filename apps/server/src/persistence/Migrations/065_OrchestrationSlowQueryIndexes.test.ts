import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("065_OrchestrationSlowQueryIndexes", (it) => {
  it.effect("creates the indexes and the planner uses them for the slow queries", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 64 });
      yield* runMigrations({ toMigrationInclusive: 65 });

      const rows = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'index'
      `;
      const indexes = new Set(rows.map((row) => row.name));
      for (const name of [
        "orchestration_v2_projection_turn_items_thread_type_idx",
        "orchestration_v2_projection_turn_items_thread_message_idx",
        "orchestration_v2_projection_turn_items_run_status_idx",
        "orchestration_v2_projection_turn_items_run_updated_idx",
        "orchestration_v2_projection_runs_running_idx",
        "orchestration_v2_projection_runs_user_message_idx",
        "orchestration_v2_projection_runs_user_message_prefix_idx",
        "orchestration_v2_projection_provider_turns_thread_completed_idx",
        "idx_orchestration_events_aggregate_version_sequence",
      ]) {
        assert.isTrue(indexes.has(name), name);
      }

      const messagePlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT json_extract(payload_json, '$.messageId'), MIN(ordinal)
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = 'thread-1' AND type IN ('user_message', 'assistant_message')
        GROUP BY json_extract(payload_json, '$.messageId')
      `;
      assert.isTrue(
        messagePlan.some((row) =>
          row.detail.includes("orchestration_v2_projection_turn_items_thread_message_idx"),
        ),
        messagePlan.map((row) => row.detail).join("\n"),
      );

      const runPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT thread_id FROM orchestration_v2_projection_runs
        WHERE json_extract(payload_json, '$.userMessageId') = 'message-1'
      `;
      assert.isTrue(
        runPlan.some((row) => row.detail.includes("orchestration_v2_projection_runs_user_message_idx")),
        runPlan.map((row) => row.detail).join("\n"),
      );
    }),
  );
});
