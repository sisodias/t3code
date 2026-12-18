import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapterSupport.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "../../testkit/fixtures/shared.ts";
import { type CapturedTurn, makeFailingTurnAdapter } from "../../testkit/FailingTurnAdapter.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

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
      makeFailingTurnAdapter({
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        driver: CLAUDE_DRIVER,
        capabilities: ClaudeProviderCapabilities,
        failures: input.failures,
        captured,
      }),
      makeFailingTurnAdapter({
        instanceId: CODEX_MODEL_SELECTION.instanceId,
        driver: CODEX_DRIVER,
        capabilities: CodexProviderCapabilities,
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
            settings: { safeguardFallbackModelSelection: input.fallback },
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
