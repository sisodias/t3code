import { CommandId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * siso: a message sent while a turn was still starting is held with `autoSteer`.
 * The moment the turn becomes steerable (run running + provider turn running),
 * promote the held message to a steer instead of waiting for the turn to end.
 */
export class AutoSteerReactor extends Context.Service<
  AutoSteerReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/AutoSteerReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const handle: AutoSteerReactor["Service"]["handle"] = (event) =>
    Effect.gen(function* () {
      if (event.type !== "run.updated" && event.type !== "provider-turn.updated") return;
      const projection = yield* projections.getThreadRecords(event.threadId, [
        "runs",
        "providerTurns",
      ]);
      const held = projection.runs
        .filter((run) => run.status === "queued" && run.autoSteer === true)
        .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal));
      if (held.length === 0) return;
      const target = projection.runs
        .filter(
          (run) =>
            run.status === "running" &&
            run.activeAttemptId !== null &&
            projection.providerTurns.some(
              (turn) => turn.runAttemptId === run.activeAttemptId && turn.status === "running",
            ),
        )
        .toSorted((a, b) => b.ordinal - a.ordinal)[0];
      if (target === undefined) return;
      for (const queued of held) {
        yield* engine.dispatch({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make(`server:auto-steer:${queued.id}`),
          threadId: event.threadId,
          queuedRunId: queued.id,
          targetRunId: target.id,
        });
      }
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("auto-steer promotion failed", { cause })),
    );

  return AutoSteerReactor.of({
    start: () => forkParked(Stream.runForEach(engine.streamDomainEvents, handle)),
    handle,
  });
});

export const layer = Layer.effect(AutoSteerReactor, make);
