// oxlint-disable effecttsgo/node-builtin-import -- reads archive files the way a person would.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, assert, it, vi } from "@effect/vitest";
import {
  NodeId,
  type OrchestrationV2AppThread,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import {
  makeDynamicToolItem,
  makeNode,
  makeRun,
  makeThread,
  nodeUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadArchive from "./ThreadArchive.ts";

// The server's own database layer, so these also prove that its stores share one archive.
const eventStore = EventStore.layer.pipe(Layer.provideMerge(Sqlite.layerConfig));
const projectionStore = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(Sqlite.layerConfig),
);
const stores = Layer.mergeAll(Sqlite.layerConfig, eventStore, projectionStore);
const layerTest = Layer.mergeAll(stores, EventSink.layer.pipe(Layer.provide(stores))).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "thread-archive-" })),
  Layer.provide(Layer.succeed(HostProcess.Hostname, "test-mac.local")),
  Layer.provideMerge(NodeServices.layer),
);

// More than two pages, so every loop here crosses a page boundary.
const ITEMS = 120;

const configure = Effect.fnUntraced(function* (target?: string) {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const folder = NodePath.join(stateDir, "vault");
  NodeFS.mkdirSync(folder, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(stateDir, "thread-archive.json"),
    JSON.stringify({ target: target ?? folder }),
  );
  return folder;
});

const seed = Effect.fnUntraced(function* (
  name: string,
  overrides: Partial<OrchestrationV2AppThread> = {},
) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const id = ThreadId.make(`thread:${name}`);
  const run = makeRun(id, RunId.make(`run:${name}`), now);
  const node = makeNode(id, NodeId.make(`node:${name}`), now, {
    status: "completed",
    runId: run.id,
  });
  yield* sink.write({
    events: [
      threadCreatedEvent(
        `event:${name}:thread`,
        makeThread(id, now, { settledAt: now, ...overrides }),
      ),
      runEvent(`event:${name}:run`, "run.created", run),
      nodeUpdatedEvent(`event:${name}:node`, node),
      ...Array.from({ length: ITEMS }, (_, index) =>
        turnItemUpdatedEvent(
          `event:${name}:item:${index}`,
          makeDynamicToolItem(id, TurnItemId.make(`item:${name}:${index}`), now, {
            ordinal: index + 1,
            runId: run.id,
            nodeId: node.id,
            output: { text: `“${name}” line ${index}\n${"x".repeat(200)}` },
          }),
        ),
      ),
    ],
  });
  return id;
});

const count = Effect.fnUntraced(function* (id: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ items: number; nodes: number; positions: number }>`
    SELECT
      (SELECT count(*) FROM orchestration_v2_projection_turn_items WHERE thread_id = ${id}) AS items,
      (SELECT count(*) FROM orchestration_v2_projection_nodes WHERE thread_id = ${id}) AS nodes,
      (SELECT count(*) FROM orchestration_v2_turn_item_positions WHERE thread_id = ${id}) AS positions
  `;
  return { ...row! };
});
const FULL = { items: ITEMS, nodes: 1, positions: ITEMS };
const EMPTY = { items: 0, nodes: 0, positions: 0 };
const NOTHING = { archived: 0, removedRows: 0 };

const filesIn = (folder: string) =>
  NodeFS.readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) =>
    NodeFS.statSync(NodePath.join(folder, name)).isFile(),
  );

afterEach(() => {
  vi.unstubAllEnvs();
});

it.effect("a thread settled over 30 days ago leaves the database and reads back unchanged", () =>
  Effect.gen(function* () {
    const archive = yield* ThreadArchive.ThreadArchive;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const folder = yield* configure();
    const id = yield* seed("old");
    const before = yield* projections.getThreadProjection(id);
    const shell = yield* projections.getThreadShell(id);
    const stored = yield* sql`
      SELECT * FROM orchestration_v2_projection_turn_items WHERE thread_id = ${id} ORDER BY ordinal
    `;
    // Everything below the published boundary has already left what clients replay.
    yield* sql`
      INSERT INTO orchestration_v2_projection_metadata (
        projection_name, schema_version, last_sequence, updated_at
      ) VALUES ('event-log-pruned-through', 1, 1000000, '1970-01-01T00:00:00.000Z')
    `;
    yield* TestClock.adjust("29 days");
    assert.deepEqual(yield* archive.run(), NOTHING);
    yield* TestClock.adjust("2 days");
    const result = yield* archive.run();
    assert.equal(result.archived, 1);
    assert.deepEqual(yield* count(id), EMPTY);
    const events = yield* sql<{ event_type: string }>`
      SELECT event_type FROM orchestration_events WHERE stream_id = ${id} ORDER BY sequence
    `;
    assert.deepEqual(
      events.map((event) => event.event_type),
      ["thread.created", "turn-item.updated"],
    );
    // The thread list never needs the archive.
    assert.deepEqual(yield* projections.getThreadShell(id), shell);
    assert.deepEqual(yield* count(id), EMPTY);

    const files = filesIn(folder);
    assert.lengthOf(files, 1);
    assert.isTrue(files[0]!.startsWith("test-mac/"));
    const lines = NodeZlib.zstdDecompressSync(NodeFS.readFileSync(NodePath.join(folder, files[0]!)))
      .toString("utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as { table: string; row: Record<string, unknown> });
    assert.deepEqual(
      lines
        .filter((line) => line.table === "orchestration_v2_projection_turn_items")
        .map((line) => line.row),
      stored.map((row) => ({ ...row })),
    );
    assert.lengthOf(
      lines.filter((line) => line.table === "orchestration_events"),
      ITEMS + 3,
    );

    assert.deepEqual(yield* projections.getThreadProjection(id), before);
    assert.deepEqual(yield* count(id), FULL);
    // Opening it keeps it live for another full period, and the file stays.
    assert.deepEqual(yield* archive.run(), NOTHING);
    yield* TestClock.adjust("31 days");
    assert.equal((yield* archive.run()).archived, 1);
    assert.lengthOf(filesIn(folder), 2);
    assert.deepEqual(yield* projections.getThreadProjection(id), before);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("live, running, unsettled, pinned and shown threads stay whatever their age", () =>
  Effect.gen(function* () {
    const archive = yield* ThreadArchive.ThreadArchive;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const folder = yield* configure();
    const source = yield* seed("fork-source");
    const running = yield* seed("running");
    const run = makeRun(running, RunId.make("run:running:live"), now, {
      ordinal: 2,
      status: "running",
    });
    yield* sink.write({ events: [runEvent("event:running:live", "run.created", run)] });
    const markItem = Effect.fnUntraced(function* (name: string, status: "running" | "waiting") {
      const id = yield* seed(name);
      yield* sink.write({
        events: [
          turnItemUpdatedEvent(
            `event:${name}:marked`,
            makeDynamicToolItem(id, TurnItemId.make(`item:${name}:0`), now, {
              status,
              runId: RunId.make(`run:${name}`),
            }),
          ),
        ],
      });
      return id;
    });
    const markNode = Effect.fnUntraced(function* (name: string, runId: RunId | null) {
      const id = yield* seed(name);
      const node = makeNode(id, NodeId.make(`node:${name}`), now, { status: "running", runId });
      yield* sink.write({ events: [nodeUpdatedEvent(`event:${name}:marked`, node)] });
      return id;
    });
    const waiting = yield* markItem("waiting", "waiting");
    const kept = [
      source,
      running,
      waiting,
      yield* markNode("outside-a-run", null),
      yield* seed("unsettled", { settledAt: null }),
      yield* seed("kept-active", { settledOverride: "active" }),
      yield* seed("pinned", { pinnedAt: now }),
      yield* seed("pinned-archived", { pinnedAt: now, archivedAt: now }),
      yield* seed("snoozed", { snoozedUntil: DateTime.add(now, { days: 90 }) }),
      yield* seed("fork", {
        settledAt: null,
        forkedFrom: { type: "run", threadId: source, runId: RunId.make("run:fork-source") },
      }),
    ];
    const archivedOnly = yield* seed("archived", { settledAt: null, archivedAt: now });
    // Their runs completed; the tool's and the to-do list's status was simply never closed.
    const staleTool = yield* markItem("stale-tool", "running");
    const staleList = yield* markNode("stale-list", RunId.make("run:stale-list"));
    yield* TestClock.adjust("400 days");
    assert.equal((yield* archive.run()).archived, 3);
    assert.deepEqual(yield* count(archivedOnly), EMPTY);
    assert.deepEqual(yield* count(staleTool), EMPTY);
    assert.deepEqual(yield* count(staleList), EMPTY);
    for (const id of kept) assert.deepEqual(yield* count(id), FULL, id);
    assert.lengthOf(filesIn(folder), 3);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("nothing leaves when the archive cannot be written", () =>
  Effect.gen(function* () {
    const archive = yield* ThreadArchive.ThreadArchive;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const missing = NodePath.join(stateDir, "not-mounted");
    yield* configure(missing);
    const id = yield* seed("old");
    yield* TestClock.adjust("31 days");
    assert.deepEqual(yield* archive.run(), NOTHING);
    assert.deepEqual(yield* count(id), FULL);
    assert.isFalse(NodeFS.existsSync(missing));
    NodeFS.writeFileSync(NodePath.join(stateDir, "thread-archive.json"), "{ not json");
    assert.deepEqual(yield* archive.run(), NOTHING);
    assert.deepEqual(yield* count(id), FULL);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("over ssh, nothing leaves until the file reads back whole", () =>
  Effect.gen(function* () {
    const archive = yield* ThreadArchive.ThreadArchive;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const folder = yield* configure();
    yield* configure(`ssh://user@vault-host${folder}`);
    // Stands in for ssh: runs the remote script here, and can cut a read short.
    const bin = NodePath.join(stateDir, "bin");
    NodeFS.mkdirSync(bin);
    NodeFS.writeFileSync(
      NodePath.join(bin, "ssh"),
      `#!/bin/sh
for script; do :; done
if [ -e '${bin}/cut' ]; then
  case "$script" in "cat '"*) sh -c "$script" | head -c 200; exit 0;; esac
fi
exec sh -c "$script"
`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${(yield* HostProcess.Environment).PATH}`);
    NodeFS.writeFileSync(NodePath.join(bin, "cut"), "");
    const id = yield* seed("old");
    const before = yield* projections.getThreadProjection(id);
    yield* TestClock.adjust("31 days");
    assert.deepEqual(yield* archive.run(), NOTHING);
    assert.deepEqual(yield* count(id), FULL);
    assert.lengthOf(filesIn(folder), 1);
    NodeFS.rmSync(NodePath.join(bin, "cut"));
    yield* TestClock.adjust("1 minute");
    assert.equal((yield* archive.run()).archived, 1);
    assert.deepEqual(yield* count(id), EMPTY);
    assert.lengthOf(
      filesIn(folder).filter((name) => name.endsWith(".partial")),
      0,
    );
    assert.deepEqual(yield* projections.getThreadProjection(id), before);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a thread that changes while it is copied stays", () =>
  Effect.gen(function* () {
    const archive = yield* ThreadArchive.ThreadArchive;
    const sql = yield* SqlClient.SqlClient;
    yield* configure();
    const id = yield* seed("old");
    yield* TestClock.adjust("31 days");
    const unsettle = sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.settledAt', NULL) WHERE thread_id = ${id}
    `.pipe(Effect.orDie, Effect.asVoid);
    assert.deepEqual(yield* archive.run(unsettle), NOTHING);
    assert.deepEqual(yield* count(id), FULL);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a new write to an archived thread brings its history back first", () =>
  Effect.gen(function* () {
    const archive = yield* ThreadArchive.ThreadArchive;
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    yield* configure();
    const id = yield* seed("old");
    yield* TestClock.adjust("31 days");
    assert.equal((yield* archive.run()).archived, 1);
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        turnItemUpdatedEvent(
          "event:old:new-item",
          makeDynamicToolItem(id, TurnItemId.make("item:old:new"), now, {
            runId: RunId.make("run:old"),
          }),
        ),
      ],
    });
    assert.deepEqual(yield* count(id), { items: ITEMS + 1, nodes: 1, positions: ITEMS + 1 });
    const [last] = yield* sql<{ turn_item_id: string }>`
      SELECT turn_item_id FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${id} ORDER BY ordinal DESC LIMIT 1
    `;
    assert.equal(last?.turn_item_id, "item:old:new");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("an interrupted removal finishes later, and a damaged file is refused", () =>
  Effect.gen(function* () {
    const archive = yield* ThreadArchive.ThreadArchive;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const folder = yield* configure();
    const id = yield* seed("old");
    const before = yield* projections.getThreadProjection(id);
    yield* TestClock.adjust("31 days");
    // Stops at the first pause after rows began to leave.
    const stopMidway = Effect.gen(function* () {
      if ((yield* count(id).pipe(Effect.orDie)).items < ITEMS) return yield* Effect.interrupt;
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    yield* Effect.exit(archive.run(stopMidway));
    const partial = yield* count(id);
    assert.isBelow(partial.items, ITEMS);
    assert.isAbove(partial.items, 0);
    assert.isAbove((yield* archive.run()).removedRows, 0);
    assert.deepEqual(yield* count(id), EMPTY);

    const file = NodePath.join(folder, filesIn(folder)[0]!);
    const good = NodeFS.readFileSync(file);
    NodeFS.writeFileSync(file, good.subarray(0, good.length - 20));
    const refused = yield* Effect.exit(projections.getThreadProjection(id));
    assert.equal(refused._tag, "Failure");
    assert.deepEqual(yield* count(id), EMPTY);
    NodeFS.writeFileSync(file, good);
    assert.deepEqual(yield* projections.getThreadProjection(id), before);
  }).pipe(Effect.provide(layerTest)),
);
