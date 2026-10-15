import {
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { crashCutRun, resumeSeat } from "./crashResume.ts";

const threadId = ThreadId.make("mcp:seat-operator");
const instanceId = ProviderInstanceId.make("claudeAgent");
const startedAt = DateTime.makeUnsafe("2026-10-15T07:34:28.000Z");

const run = (ordinal: number, extra: Record<string, unknown>) =>
  ({
    id: RunId.make(`run:${ordinal}`),
    ordinal,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "claude-opus-5-5" },
    status: "completed",
    requestedAt: DateTime.makeUnsafe("2026-10-15T07:00:00.000Z"),
    completedAt: DateTime.makeUnsafe("2026-10-15T07:33:54.000Z"),
    ...extra,
  }) as unknown as OrchestrationV2Run;

// OPERATOR on 15 Oct: 18 cut, 19 resumed and cut, 20 resumed and failed when the disk filled.
const operatorRuns = [
  run(18, { status: "cancelled" }),
  run(19, { status: "cancelled", restartContinuationOfRunId: RunId.make("run:18") }),
  run(20, { status: "failed", restartContinuationOfRunId: RunId.make("run:19") }),
];

const dispatches = (projection: {
  runs: ReadonlyArray<OrchestrationV2Run>;
  [k: string]: unknown;
}) =>
  Effect.gen(function* () {
    const sent: Array<Extract<OrchestrationV2Command, { type: "message.dispatch" }>> = [];
    yield* resumeSeat(threadId, startedAt).pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: threadId,
                providerInstanceId: instanceId,
                archivedAt: null,
                deletedAt: null,
                settledOverride: null,
                snoozedUntil: null,
              },
              messages: [],
              turnItems: [],
              ...projection,
            } as never),
          dispatch: (command) => {
            if (command.type === "message.dispatch") sent.push(command);
            return Effect.succeed({} as never);
          },
        }),
      ),
    );
    return sent;
  });

it("picks the seat's latest turn when a crash cut or failed it", () => {
  assert.equal(crashCutRun([run(18, { status: "cancelled" })], startedAt)?.id, "run:18");
  assert.equal(crashCutRun([run(18, { status: "failed" })], startedAt)?.id, "run:18");
  // A finished turn, or one that ended long before this start, is left alone.
  assert.equal(crashCutRun([run(18, {})], startedAt), undefined);
  assert.equal(
    crashCutRun(
      [run(18, { status: "failed", completedAt: DateTime.makeUnsafe("2026-10-15T06:00:00Z") })],
      startedAt,
    ),
    undefined,
  );
  assert.equal(crashCutRun(operatorRuns, startedAt)?.id, "run:20");
  // A turn already resumed three times in a row is a person's call.
  const looping = [
    ...operatorRuns.slice(0, 2),
    run(20, { status: "cancelled", restartContinuationOfRunId: RunId.make("run:19") }),
    run(21, { status: "failed", restartContinuationOfRunId: RunId.make("run:20") }),
  ];
  assert.equal(crashCutRun(looping, startedAt), undefined);
});

it.effect("resumes a failed seat turn and says the server crashed", () =>
  Effect.gen(function* () {
    const sent = yield* dispatches({ runs: operatorRuns });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.restartContinuationOfRunId, "run:20");
    assert.match(sent[0]!.text, /^SISO Code crashed at \d\d:\d\d and resumed this turn\./);
    assert.ok(sent[0]!.commandId.startsWith("command:siso-crash-resume:run:20:"));
  }),
);

it.effect("does not resume twice, or a turn the user stopped", () =>
  Effect.gen(function* () {
    const runs = [run(20, { status: "cancelled" })];
    for (const id of ["message:siso-crash-resume:run:20", "message:restart-continuation:run:20"])
      assert.equal((yield* dispatches({ runs, messages: [{ id: MessageId.make(id) }] })).length, 0);
    assert.equal(
      (yield* dispatches({
        runs,
        turnItems: [{ runId: RunId.make("run:20"), type: "run_interrupt_request" }],
      })).length,
      0,
    );
    // A newer turn already ran: nothing to resume.
    assert.equal(
      (yield* dispatches({ runs: [...runs, run(21, { status: "running" })] })).length,
      0,
    );
  }),
);
