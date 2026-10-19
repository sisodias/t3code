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
  userMessageId: "message-1",
  providerThreadId: "provider-thread-1",
  ...over,
});

const harness = (records: {
  runs: unknown[];
  providerTurns: unknown[];
  messages?: unknown[];
  supportsActiveSteering?: boolean;
}) => {
  const dispatched: Array<Record<string, unknown>> = [];
  const layer = AutoSteerReactor.layer.pipe(
    Layer.provide(
      Layer.succeed(Orchestrator.OrchestratorV2, {
        dispatch: (command: Record<string, unknown>) => Effect.sync(() => dispatched.push(command)),
      } as never),
    ),
    Layer.provide(
      Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        getThreadRecords: () =>
          Effect.succeed({
            ...records,
            messages: records.messages ?? [{ id: "message-1", text: "Follow-up", attachments: [] }],
            providerThreads: [{ id: "provider-thread-1", providerSessionId: "session-1" }],
            providerSessions: [
              {
                id: "session-1",
                capabilities: {
                  turns: {
                    supportsActiveSteering: records.supportsActiveSteering ?? true,
                  },
                },
              },
            ],
          }),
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

for (const createdBy of ["user", "agent"]) {
  it.effect(`promotes a queued ${createdBy} message as soon as startup becomes steerable`, () => {
    const records = {
      runs: [
        run({ status: "starting" }),
        run({
          id: "run-2",
          ordinal: 2,
          status: "queued",
          autoSteer: true,
          userMessageId: "message-2",
        }),
      ],
      providerTurns: [{ runAttemptId: "attempt-1", status: "pending" }],
      messages: [
        { id: "message-1", text: "Work", attachments: [] },
        { id: "message-2", text: "Follow-up", attachments: [], createdBy },
      ],
    };
    const { dispatched, layer } = harness(records);
    return Effect.gen(function* () {
      const reactor = yield* AutoSteerReactor.AutoSteerReactor;
      yield* reactor.handle(event);
      assert.equal(dispatched.length, 0);
      records.runs[0] = run({});
      records.providerTurns[0]!.status = "running";
      yield* reactor.handle(event);
      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0]!.queuedRunId, "run-2");
    }).pipe(Effect.provide(layer));
  });
}

for (const automatic of [{ notification: {} }, { delegatedCompletion: {} }]) {
  it.effect(`keeps ${Object.keys(automatic)[0]} deliveries queued even with autoSteer`, () => {
    const { dispatched, layer } = harness({
      runs: [
        run({}),
        run({ id: "run-2", status: "queued", autoSteer: true, userMessageId: "message-2" }),
      ],
      providerTurns: [{ runAttemptId: "attempt-1", status: "running" }],
      messages: [
        { id: "message-1", text: "Work", attachments: [] },
        { id: "message-2", text: "Completed", attachments: [], ...automatic },
      ],
    });
    return Effect.gen(function* () {
      yield* (yield* AutoSteerReactor.AutoSteerReactor).handle(event);
      assert.equal(dispatched.length, 0);
    }).pipe(Effect.provide(layer));
  });
}

it.effect("keeps messages queued for providers without active steering", () => {
  const { dispatched, layer } = harness({
    runs: [run({}), run({ id: "run-2", status: "queued", autoSteer: true })],
    providerTurns: [{ runAttemptId: "attempt-1", status: "running" }],
    supportsActiveSteering: false,
  });
  return Effect.gen(function* () {
    yield* (yield* AutoSteerReactor.AutoSteerReactor).handle(event);
    assert.equal(dispatched.length, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("holds auto-steer messages while the active turn is compaction", () => {
  const { dispatched, layer } = harness({
    runs: [
      run({}),
      run({ id: "run-2", status: "queued", autoSteer: true, userMessageId: "message-2" }),
    ],
    providerTurns: [{ runAttemptId: "attempt-1", status: "running" }],
    messages: [
      { id: "message-1", text: "/compact", attachments: [] },
      { id: "message-2", text: "Follow-up", attachments: [] },
    ],
  });
  return Effect.gen(function* () {
    yield* (yield* AutoSteerReactor.AutoSteerReactor).handle(event);
    assert.equal(dispatched.length, 0);
  }).pipe(Effect.provide(layer));
});
