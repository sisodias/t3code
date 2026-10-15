import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { quietRuns } from "./stuckRunWatchdog.ts";

const START = "2026-10-15T07:39:39.829Z";
const CUTOFF = "2026-10-15T08:00:00.000Z"; // ten minutes before "now"

const seedRun = Effect.fn(function* (
  id: string,
  options: {
    readonly lastItemAt?: string;
    readonly runningItem?: boolean;
    readonly question?: boolean;
    readonly status?: string;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${id}, 'project', ${id}, 'claudeAgent', 'full-access', 'default', ${START}, ${START}, '{}')`;
  yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
    VALUES (${`run:${id}`}, ${id}, 1, 'claudeAgent', ${options.status ?? "running"}, ${START}, ${JSON.stringify({ startedAt: START })})`;
  if (options.lastItemAt)
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
      VALUES (${`item:${id}`}, ${id}, ${`run:${id}`}, 1, 'command_execution', ${options.runningItem ? "running" : "completed"}, ${options.lastItemAt}, '{}')`;
  if (options.question)
    yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests (runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json)
      VALUES (${`req:${id}`}, ${id}, 'node', 'user-input', 'pending', ${START}, '{}')`;
});

describe("stuck-run watchdog", () => {
  it.effect("picks a running run that went quiet, and nothing that is still working", () =>
    Effect.gen(function* () {
      // HALO run 160: its last tool call finished at 07:39 and nothing came after.
      yield* seedRun("halo", { lastItemAt: "2026-10-15T07:39:39.937Z" });
      yield* seedRun("fresh", { lastItemAt: "2026-10-15T08:05:00.000Z" });
      yield* seedRun("long-command", { lastItemAt: "2026-10-15T07:40:00.000Z", runningItem: true });
      yield* seedRun("asking", { lastItemAt: "2026-10-15T07:40:00.000Z", question: true });
      yield* seedRun("done", { lastItemAt: "2026-10-15T07:40:00.000Z", status: "completed" });
      yield* seedRun("silent-start", {});
      const quiet = yield* quietRuns(CUTOFF);
      assert.deepStrictEqual(quiet.map((run) => run.run_id).toSorted(), [
        "run:halo",
        "run:silent-start",
      ]);
      assert.strictEqual(
        quiet.find((run) => run.run_id === "run:halo")?.last_at,
        "2026-10-15T07:39:39.937Z",
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
