import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tracer from "effect/Tracer";
import * as Statement from "effect/sql/Statement";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

it.effect("live shell refreshes use the reader while a writer transaction remains open", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-shell-reader-" });
    const persistence = SqlitePersistence.layerFromPath(path.join(directory, "state.sqlite"));
    return yield* Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const connections: Array<unknown> = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (time, exit) => {
            end(time, exit);
            if (span.attributes.has("db.connection"))
              connections.push(span.attributes.get("db.connection"));
          };
          return span;
        },
      });
      const missing = ThreadId.make("missing-shell");
      assert.isNull(
        yield* store
          .getThreadShell(missing)
          .pipe(
            Effect.withTracer(tracer),
            Effect.provideService(Statement.SpanPropagationEnabled, true),
          ),
      );
      assert.isNotEmpty(connections);
      assert.isTrue(connections.every((connection) => connection === "reader"));

      const acquired = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const writer = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`SELECT 1`;
            yield* Deferred.succeed(acquired, undefined);
            yield* Deferred.await(release);
          }),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(acquired);
      yield* store.getThreadShell(missing).pipe(
        Effect.tap((shell) => Effect.sync(() => assert.isNull(shell))),
        Effect.ensuring(Deferred.succeed(release, undefined)),
      );
      yield* Fiber.join(writer);
    }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(persistence))));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
