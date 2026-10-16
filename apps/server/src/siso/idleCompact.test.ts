import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { finishedCompactsOnReadSeats, idleHeavySeats } from "./idleCompact.ts";

const CUTOFF = "2026-10-16T00:00:00.000Z"; // an hour before "now"
const OLD = "2026-10-15T13:58:19.907Z";
const RECENT = "2026-10-16T00:30:00.000Z";

const seedSeat = Effect.fn(function* (
  id: string,
  options: {
    readonly used?: number;
    readonly status?: string;
    readonly completedAt?: string;
    readonly visitedAt?: string;
    readonly messageId?: string;
    readonly provider?: string;
    readonly queuedBehind?: boolean;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const completedAt = options.completedAt ?? OLD;
  yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json, provider_instance_id)
    VALUES (${id}, 'project', ${id}, 'claudeAgent', 'full-access', 'default', ${OLD}, ${OLD}, ${JSON.stringify({ lastVisitedAt: options.visitedAt ?? null })}, ${options.provider ?? "claudeAgent"})`;
  yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
    VALUES (${`run:${id}`}, ${id}, 1, 'claudeAgent', ${options.status ?? "completed"}, '2026-10-15T13:00:00.000Z', ${completedAt}, ${JSON.stringify({ userMessageId: options.messageId ?? `message:${id}` })})`;
  if (options.queuedBehind)
    yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${`run:${id}:2`}, ${id}, 2, 'claudeAgent', 'queued', '2026-10-15T12:00:00.000Z', '{}')`;
  if (options.used !== undefined)
    yield* sql`INSERT INTO orchestration_v2_projection_provider_turns (provider_turn_id, thread_id, provider_thread_id, node_id, ordinal, status, completed_at, payload_json)
      VALUES (${`turn:${id}`}, ${id}, ${`pt:${id}`}, 'node', 1, 'completed', ${completedAt}, ${JSON.stringify({ tokenUsage: { usedTokens: options.used, updatedAt: completedAt } })})`;
});

describe("idle seat compaction", () => {
  it.effect("picks idle heavy seats only, and re-marks a read seat after its compact", () =>
    Effect.gen(function* () {
      // AGENT-BASE overnight: 144K of 1M (14%), last turn 13:58 the day before, read.
      yield* seedSeat("agent-base", { used: 143_939, visitedAt: "2026-10-15T14:00:00.000Z" });
      yield* seedSeat("unread", { used: 150_000 });
      yield* seedSeat("light", { used: 40_000 });
      yield* seedSeat("recent", { used: 300_000, completedAt: RECENT });
      yield* seedSeat("running", { used: 300_000, status: "running" });
      yield* seedSeat("queued", { used: 300_000, queuedBehind: true });
      yield* seedSeat("other-provider", { used: 300_000, provider: "opencode" });
      yield* seedSeat("compacted", {
        used: 300_000,
        messageId: "message:siso-idle-compact:run:x:read",
        visitedAt: "2026-10-15T13:00:00.000Z",
      });
      yield* seedSeat("not-a-seat", { used: 300_000 });
      const ids = [
        "agent-base",
        "unread",
        "light",
        "recent",
        "running",
        "queued",
        "other-provider",
        "compacted",
      ];
      const picked = yield* idleHeavySeats(ids, CUTOFF);
      assert.deepStrictEqual(
        picked.map((seat) => [seat.thread_id, seat.used, Boolean(seat.read)]),
        [
          ["unread", 150_000, false],
          ["agent-base", 143_939, true],
        ],
      );
      // The finished compact on a seat read before it is marked visited at its end, once.
      const finished = yield* finishedCompactsOnReadSeats();
      assert.deepStrictEqual(
        finished.map((run) => run.thread_id),
        ["compacted"],
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
