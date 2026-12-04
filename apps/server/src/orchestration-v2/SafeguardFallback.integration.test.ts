import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  type ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "./testkit/fixtures/shared.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const projectId = ProjectId.make("project:safeguard-fallback");
const USER_TEXT = "Audit the login flow for injection bugs.";

// The text Claude Code reports, as T3 recorded it on the HALO owner thread.
const safeguardFailure = makeProviderFailure({
  class: "provider_error",
  message:
    "API Error: Opus 5.5's safeguards flagged this session. Details: `[cyber]` Try rephrasing the request.",
});
const rateLimitFailure = makeProviderFailure({
  class: "provider_error",
  message: "API Error: 429 rate_limit_error: Number of requests has exceeded your rate limit.",
});

interface CapturedTurn {
  readonly driver: ProviderDriverKind;
  readonly text: string;
  readonly model: string;
}

function unimplemented(driver: ProviderDriverKind, detail: string) {
  return Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));
}

/** Answers every turn at once; a turn whose model is in `failures` fails with that failure. */
function makeAdapter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly failures: Readonly<Record<string, OrchestrationV2ProviderFailure>>;
  readonly captured: Ref.Ref<ReadonlyArray<CapturedTurn>>;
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
                },
              ]);
              const failure = input.failures[turnInput.modelSelection.model];
              const status = failure === undefined ? "completed" : "failed";
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}`,
              );
              const at = yield* DateTime.now;
              const providerEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event> = [
                {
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
                    completedAt: at,
                  },
                },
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
                    status,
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

const terminalRuns = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.filter((run) => run.status === "completed" || run.status === "failed");

const runScenario = (input: {
  readonly name: string;
  readonly fallback: ModelSelection | null;
  readonly failures: Readonly<Record<string, OrchestrationV2ProviderFailure>>;
  /** How many runs end before the thread is checked. */
  readonly expectedRuns: number;
}) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make(`thread:safeguard-fallback:${input.name}`);
    const cwd = yield* checkpointWorkspace(`safeguard-fallback-${input.name}`);
    const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
      makeAdapter({
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        driver: CLAUDE_DRIVER,
        capabilities: ClaudeProviderCapabilitiesV2,
        failures: input.failures,
        captured,
      }),
      makeAdapter({
        instanceId: CODEX_MODEL_SELECTION.instanceId,
        driver: CODEX_DRIVER,
        capabilities: CodexProviderCapabilitiesV2,
        failures: {},
        captured,
      }),
    ]);
    return yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${input.name}:create`),
        threadId,
        projectId,
        createdBy: "user",
        creationSource: "web",
        title: "Safeguard fallback",
        modelSelection: CLAUDE_MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const afterSequence = yield* eventSink.latestSequence();
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${input.name}:send`),
        threadId,
        messageId: MessageId.make(`${input.name}:user`),
        createdBy: "user",
        creationSource: "web",
        text: USER_TEXT,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      yield* eventSink.stream({ afterSequence }).pipe(
        Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
        Stream.filter((projection) => terminalRuns(projection).length >= input.expectedRuns),
        Stream.take(1),
        Stream.runDrain,
      );
      // Leave time for a fallback that should not happen to show up anyway. The flagged case
      // shows a fallback lands well inside this window.
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a reaction that decides to do nothing emits no event to await; this only bounds how long the negative cases look.
      yield* Effect.sleep("750 millis");
      yield* worker.drain();
      return {
        projection: yield* orchestrator.getThreadProjection(threadId),
        captured: yield* Ref.get(captured),
      };
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          {
            name: `safeguard-fallback-${input.name}`,
            runtimePolicyOverride: {
              cwd,
              approvalPolicy: "never",
              sandboxPolicy: { type: "readOnly" },
            },
          },
          layerRegistry,
          {
            runEffectWorker: true,
            serverSettings: { safeguardFallbackModelSelection: input.fallback },
          },
        ),
      ),
    );
  });

const notices = (projection: OrchestrationV2ThreadProjection) =>
  projection.turnItems.flatMap((item) => (item.type === "system_notice" ? [item.message] : []));

describe("safeguard fallback", () => {
  it.live("switches to the fallback model and sends the refused message once more", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "flagged",
        fallback: CODEX_MODEL_SELECTION,
        failures: { [CLAUDE_MODEL_SELECTION.model]: safeguardFailure },
        expectedRuns: 2,
      });
      assert.deepEqual(
        projection.runs.map((run) => [run.status, run.modelSelection.instanceId]),
        [
          ["failed", CLAUDE_MODEL_SELECTION.instanceId],
          ["completed", CODEX_MODEL_SELECTION.instanceId],
        ],
      );
      assert.deepEqual(projection.thread.modelSelection, CODEX_MODEL_SELECTION);
      assert.deepEqual(
        captured.map((turn) => turn.driver),
        [CLAUDE_DRIVER, CODEX_DRIVER],
      );
      assert.equal(captured[0]?.text, USER_TEXT);
      // Switching providers hands over the thread so far, then sends the same message.
      assert.isTrue(captured[1]?.text.endsWith(`User message:\n${USER_TEXT}`));
      const resent = projection.messages.filter(
        (message) => message.role === "user" && message.text === USER_TEXT,
      );
      assert.lengthOf(resent, 2);
      assert.equal(resent[1]?.runId, projection.runs[1]?.id);
      const fallbackNotices = notices(projection).filter((message) =>
        message.startsWith("Claude's safeguards refused this message."),
      );
      assert.deepEqual(fallbackNotices, [
        "Claude's safeguards refused this message. Switched to GPT-6 Luna and sent it again.",
      ]);
    }),
  );

  it.live("does nothing without a fallback model", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "unset",
        fallback: null,
        failures: { [CLAUDE_MODEL_SELECTION.model]: safeguardFailure },
        expectedRuns: 1,
      });
      assert.deepEqual(
        projection.runs.map((run) => run.status),
        ["failed"],
      );
      assert.deepEqual(projection.thread.modelSelection, CLAUDE_MODEL_SELECTION);
      assert.lengthOf(captured, 1);
    }),
  );

  it.live("does nothing when Claude fails for another reason", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "rate-limit",
        fallback: CODEX_MODEL_SELECTION,
        failures: { [CLAUDE_MODEL_SELECTION.model]: rateLimitFailure },
        expectedRuns: 1,
      });
      assert.deepEqual(
        projection.runs.map((run) => run.status),
        ["failed"],
      );
      assert.deepEqual(projection.thread.modelSelection, CLAUDE_MODEL_SELECTION);
      assert.lengthOf(captured, 1);
    }),
  );

  it.live("falls back only once when the resend is refused too", () =>
    Effect.gen(function* () {
      const fallback = { instanceId: CLAUDE_MODEL_SELECTION.instanceId, model: "claude-opus-5-5" };
      const { projection, captured } = yield* runScenario({
        name: "flagged-twice",
        fallback,
        failures: {
          [CLAUDE_MODEL_SELECTION.model]: safeguardFailure,
          [fallback.model]: safeguardFailure,
        },
        expectedRuns: 2,
      });
      assert.deepEqual(
        projection.runs.map((run) => [run.status, run.modelSelection.model]),
        [
          ["failed", CLAUDE_MODEL_SELECTION.model],
          ["failed", fallback.model],
        ],
      );
      assert.deepEqual(
        captured.map((turn) => turn.model),
        [CLAUDE_MODEL_SELECTION.model, fallback.model],
      );
    }),
  );
});
