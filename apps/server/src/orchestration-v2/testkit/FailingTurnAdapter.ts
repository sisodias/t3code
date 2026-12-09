import {
  MessageId,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type ProviderDriverKind,
  type ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  TurnItemId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

export interface CapturedTurn {
  readonly driver: ProviderDriverKind;
  readonly text: string;
  readonly model: string;
  /** `createdBy/creationSource`. Claude sends no prompt for an `agent/provider` wake. */
  readonly source: string;
}

function unimplemented(driver: ProviderDriverKind, detail: string) {
  return Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));
}

/**
 * Answers every turn at once; a turn whose model is in `failures` fails with that failure. A turn
 * whose text is in `holdTexts` starts and stays running, such as a parent that delegates work.
 */
export function makeFailingTurnAdapter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly failures: Readonly<Record<string, OrchestrationV2ProviderFailure>>;
  readonly captured: Ref.Ref<ReadonlyArray<CapturedTurn>>;
  readonly holdTexts?: ReadonlyArray<string>;
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(input.capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver: input.driver,
          providerInstanceId: input.instanceId,
          status: "ready",
          cwd: sessionInput.runtimePolicy.cwd ?? process.cwd(),
          model: sessionInput.modelSelection.model,
          capabilities: input.capabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };
        const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
          instanceId: input.instanceId,
          driver: input.driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession,
          events: Stream.fromPubSub(events),
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              const createdAt = yield* DateTime.now;
              const nativeId = `${input.instanceId}:${threadInput.threadId}`;
              return {
                id: ProviderThreadId.make(`provider-thread:${nativeId}`),
                driver: input.driver,
                providerInstanceId: input.instanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: threadInput.threadId,
                ownerNodeId: null,
                nativeThreadRef: { driver: input.driver, nativeId, strength: "strong" },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                contextUsage: null,
                forkedFrom: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          compactThread: (turnInput) => runtime.startTurn(turnInput),
          startTurn: (turnInput) =>
            Effect.gen(function* () {
              yield* Effect.yieldNow;
              yield* Ref.update(input.captured, (turns) => [
                ...turns,
                {
                  driver: input.driver,
                  text: turnInput.message.text,
                  model: turnInput.modelSelection.model,
                  source: `${turnInput.message.createdBy}/${turnInput.message.creationSource}`,
                },
              ]);
              const held = input.holdTexts?.includes(turnInput.message.text) === true;
              const failure = input.failures[turnInput.modelSelection.model];
              const status = held ? "running" : failure === undefined ? "completed" : "failed";
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}`,
              );
              const at = yield* DateTime.now;
              const providerTurn: ProviderAdapter.ProviderAdapterV2Event = {
                type: "provider_turn.updated",
                driver: input.driver,
                providerTurn: {
                  id: providerTurnId,
                  providerThreadId: turnInput.providerThread.id,
                  nodeId: turnInput.rootNodeId,
                  runAttemptId: turnInput.attemptId,
                  nativeTurnRef: {
                    driver: input.driver,
                    nativeId: `native-turn:${providerTurnId}`,
                    strength: "strong",
                  },
                  ordinal: turnInput.runOrdinal,
                  status,
                  startedAt: at,
                  completedAt: held ? null : at,
                },
              };
              if (held) {
                yield* PubSub.publish(events, providerTurn);
                return;
              }
              const providerEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event> = [
                providerTurn,
                {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(`turn-item:${providerTurnId}:assistant`),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100 + 1,
                    status: status === "completed" ? "completed" : "failed",
                    title: null,
                    startedAt: at,
                    completedAt: at,
                    updatedAt: at,
                    type: "assistant_message",
                    messageId: MessageId.make(`message:${providerTurnId}:assistant`),
                    text: failure === undefined ? `${input.driver} answered` : "",
                    streaming: false,
                  },
                },
                {
                  type: "turn.terminal",
                  driver: input.driver,
                  providerThreadId: turnInput.providerThread.id,
                  providerTurnId,
                  runOrdinal: turnInput.runOrdinal,
                  ...(failure === undefined
                    ? { status: "completed" as const, failure: null }
                    : {
                        status: "failed" as const,
                        failureItemOrdinal: turnInput.runOrdinal * 100 + 2,
                        failure,
                      }),
                  threadDisposition: "reusable",
                },
              ];
              for (const event of providerEvents) yield* PubSub.publish(events, event);
            }),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => unimplemented(input.driver, "unused"),
          rollbackThread: () => unimplemented(input.driver, "unused"),
          forkThread: () => unimplemented(input.driver, "unused"),
        };
        return runtime;
      }),
  };
}
