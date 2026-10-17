import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as AutoSteerReactor from "./AutoSteerReactor.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Layer from "effect/Layer";

const run = (over: Record<string, unknown>) => ({
  id: "run-1",
  ordinal: 1,
  status: "running",
  activeAttemptId: "attempt-1",
  ...over,
});

const harness = (records: { runs: unknown[]; providerTurns: unknown[] }) => {
  const dispatched: Array<Record<string, unknown>> = [];
  const layer = AutoSteerReactor.layer.pipe(
    Layer.provide(
      Layer.succeed(Orchestrator.OrchestratorV2, {
        dispatch: (command: Record<string, unknown>) => Effect.sync(() => dispatched.push(command)),
      } as never),
    ),
    Layer.provide(
      Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        getThreadRecords: () => Effect.succeed(records),
      } as never),
    ),
  );
  return { dispatched, layer };
};

const event = { type: "provider-turn.updated", threadId: "thread-1" } as never;

it.effect("promotes an auto-steer held message once the turn is steerable", () => {
  const { dispatched, layer } = harness({
    runs: [run({}), run({ id: "run-2", ordinal: 2, status: "queued", autoSteer: true })],
    providerTurns: [{ runAttemptId: "attempt-1", status: "running" }],
  });
  return Effect.gen(function* () {
    const reactor = yield* AutoSteerReactor.AutoSteerReactor;
    yield* reactor.handle(event);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0]!.type, "queued-message.promote-to-steer");
    assert.equal(dispatched[0]!.queuedRunId, "run-2");
    assert.equal(dispatched[0]!.targetRunId, "run-1");
  }).pipe(Effect.provide(layer));
});

it.effect("keeps holding while the turn is not steerable yet", () => {
  const { dispatched, layer } = harness({
    runs: [
      run({ status: "starting" }),
      run({ id: "run-2", ordinal: 2, status: "queued", autoSteer: true }),
    ],
    providerTurns: [],
  });
  return Effect.gen(function* () {
    const reactor = yield* AutoSteerReactor.AutoSteerReactor;
    yield* reactor.handle(event);
    assert.equal(dispatched.length, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("leaves an ordinary queued message queued", () => {
  const { dispatched, layer } = harness({
    runs: [run({}), run({ id: "run-2", ordinal: 2, status: "queued" })],
    providerTurns: [{ runAttemptId: "attempt-1", status: "running" }],
  });
  return Effect.gen(function* () {
    const reactor = yield* AutoSteerReactor.AutoSteerReactor;
    yield* reactor.handle(event);
    assert.equal(dispatched.length, 0);
  }).pipe(Effect.provide(layer));
});
