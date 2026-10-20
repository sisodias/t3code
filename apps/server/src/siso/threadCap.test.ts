import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { threadsOverCap } from "./threadCap.ts";

const insertThread = (
  id: string,
  updatedAt: string,
  payload: { readonly archivedAt?: string; readonly pinnedAt?: string } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: id,
      project_id: "project:test",
      title: id,
      default_provider: "codex",
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_at: updatedAt,
      updated_at: updatedAt,
      payload_json: JSON.stringify({ archivedAt: null, pinnedAt: null, ...payload }),
    })}`;
  });

const insertRun = (threadId: string, status: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: `run:${threadId}`,
      thread_id: threadId,
      ordinal: 1,
      provider: "codex",
      status,
      requested_at: "2026-10-20T00:00:00.000Z",
      payload_json: "{}",
    })}`;
  });

it.effect(
  "archives the oldest idle threads past the cap and spares pinned, kept and busy ones",
  () =>
    Effect.gen(function* () {
      yield* insertThread("oldest-pinned", "2026-01-01T00:00:00.000Z", {
        pinnedAt: "2026-01-02T00:00:00.000Z",
      });
      yield* insertThread("oldest-seat", "2026-01-02T00:00:00.000Z");
      yield* insertThread("old-running", "2026-01-03T00:00:00.000Z");
      yield* insertRun("old-running", "running");
      yield* insertThread("old-a", "2026-01-04T00:00:00.000Z");
      yield* insertThread("old-b", "2026-01-05T00:00:00.000Z");
      yield* insertThread("newer", "2026-01-06T00:00:00.000Z");
      yield* insertThread("newest", "2026-01-07T00:00:00.000Z");
      yield* insertThread("already-archived", "2025-01-01T00:00:00.000Z", {
        archivedAt: "2025-02-01T00:00:00.000Z",
      });

      assert.deepStrictEqual(yield* threadsOverCap(7, ["oldest-seat"]), []);
      assert.deepStrictEqual(yield* threadsOverCap(5, ["oldest-seat"]), ["old-a", "old-b"]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
