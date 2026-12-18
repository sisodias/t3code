import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { AntigravityProviderCapabilities } from "../provider/acp/AntigravityConfig.ts";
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
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");
const ANTIGRAVITY_MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("antigravityUltra20x"),
  model: "gemini-helium-high",
};
const ANTIGRAVITY_BACKUP_MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("antigravityTrillions"),
  model: "gemini-helium-high",
};
const projectId = ProjectId.make("project:limit-fallback");
const USER_TEXT = "Set up the broadcast settings on the HALO box.";
const PARENT_TEXT = "Delegate the HALO setup to a helper.";

// What T3 recorded when HALO's delegated child hit the HALO seat's weekly limit on 29 Nov.
const weeklyLimitFailure = makeProviderFailure({
  class: "usage_limit",
  message: "Claude API rate limit reached. Try again later.",
  code: "api_error_429",
  retryable: true,
  resetAt: "2099-12-01T13:00:00.000Z",
});
// A provider that reports the limit only in its text.
const textOnlyLimitFailure = makeProviderFailure({
  class: "provider_error",
  message: "You've hit your weekly limit · resets Dec 1, 1pm (UTC)",
});
const serverFailure = makeProviderFailure({
  class: "provider_error",
  message: "API Error: 500 Internal server error.",
});

const terminalRuns = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.filter((run) => run.status === "completed" || run.status === "failed");

const notices = (projection: OrchestrationV2ThreadProjection) =>
  projection.turnItems.flatMap((item) => (item.type === "system_notice" ? [item.message] : []));

const harness = (input: {
  readonly name: string;
  readonly fallback: ModelSelection | null;
  readonly failures: Readonly<Record<string, OrchestrationV2ProviderFailure>>;
  readonly captured: Ref.Ref<ReadonlyArray<CapturedTurn>>;
  readonly cwd: string;
}) =>
  ProviderReplayHarness.layerWithRegistry(
    {
      name: `limit-fallback-${input.name}`,
      runtimePolicyOverride: {
        cwd: input.cwd,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly" },
      },
    },
    ProviderAdapterRegistry.layerFromAdapters([
      makeFailingTurnAdapter({
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        driver: CLAUDE_DRIVER,
        capabilities: ClaudeProviderCapabilities,
        failures: input.failures,
        captured: input.captured,
      }),
      makeFailingTurnAdapter({
        instanceId: CODEX_MODEL_SELECTION.instanceId,
        driver: CODEX_DRIVER,
        capabilities: CodexProviderCapabilities,
        failures: input.failures,
        captured: input.captured,
        holdTexts: [PARENT_TEXT],
      }),
      makeFailingTurnAdapter({
        instanceId: ANTIGRAVITY_MODEL_SELECTION.instanceId,
        driver: ANTIGRAVITY_DRIVER,
        capabilities: AntigravityProviderCapabilities,
        failures: input.failures,
        captured: input.captured,
      }),
      makeFailingTurnAdapter({
        instanceId: ANTIGRAVITY_BACKUP_MODEL_SELECTION.instanceId,
        driver: ANTIGRAVITY_DRIVER,
        capabilities: AntigravityProviderCapabilities,
        failures: {},
        captured: input.captured,
      }),
    ]),
    {
      runEffectWorker: true,
      settings: {
        limitFallbackModelSelection: input.fallback,
        providerInstances: {
          [ANTIGRAVITY_MODEL_SELECTION.instanceId]: {
            driver: ANTIGRAVITY_DRIVER,
            enabled: true,
          },
          [ANTIGRAVITY_BACKUP_MODEL_SELECTION.instanceId]: {
            driver: ANTIGRAVITY_DRIVER,
            enabled: true,
          },
        },
      },
    },
  );

/** Waits until `threadId` has `expectedRuns` ended runs, then leaves time for a stray fallback. */
const settle = (threadId: ThreadId, afterSequence: number, expectedRuns: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    yield* eventSink.stream({ afterSequence }).pipe(
      Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
      Stream.filter((projection) => terminalRuns(projection).length >= expectedRuns),
      Stream.take(1),
      Stream.runDrain,
    );
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a reaction that decides to do nothing emits no event to await; this only bounds how long the negative cases look.
    yield* Effect.sleep("750 millis");
    yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
  });

const runScenario = (input: {
  readonly name: string;
  readonly initialModelSelection?: ModelSelection;
  readonly fallback: ModelSelection | null;
  readonly failures: Readonly<Record<string, OrchestrationV2ProviderFailure>>;
  /** How many runs end before the thread is checked. */
  readonly expectedRuns: number;
  /** A background task's completion is sent by the agent's own CLI. */
  readonly sentBy?: { readonly createdBy: "agent"; readonly creationSource: "provider" };
}) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make(`thread:limit-fallback:${input.name}`);
    const cwd = yield* checkpointWorkspace(`limit-fallback-${input.name}`);
    const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    return yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`${input.name}:create`),
        threadId,
        projectId,
        createdBy: "user",
        creationSource: "web",
        title: "Limit fallback",
        modelSelection: input.initialModelSelection ?? CLAUDE_MODEL_SELECTION,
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
        createdBy: input.sentBy?.createdBy ?? "user",
        creationSource: input.sentBy?.creationSource ?? "web",
        text: USER_TEXT,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      yield* settle(threadId, afterSequence, input.expectedRuns);
      return {
        projection: yield* orchestrator.getThreadProjection(threadId),
        captured: yield* Ref.get(captured),
      };
    }).pipe(Effect.provide(harness({ ...input, captured, cwd })));
  });

describe("limit fallback", () => {
  it.live("switches to the fallback model and sends the limited message once more", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "limited",
        fallback: CODEX_MODEL_SELECTION,
        failures: { [CLAUDE_MODEL_SELECTION.model]: weeklyLimitFailure },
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
      assert.isTrue(captured[1]?.text.endsWith(`User message:\n${USER_TEXT}`));
      const resent = projection.messages.filter(
        (message) => message.role === "user" && message.text === USER_TEXT,
      );
      assert.lengthOf(resent, 2);
      assert.equal(resent[1]?.runId, projection.runs[1]?.id);
      assert.deepEqual(
        notices(projection).filter((message) => message.startsWith("This model's usage limit")),
        ["This model's usage limit was reached. Switched to GPT-6 Luna and sent it again."],
      );
    }),
  );

  // regression: a background task's completion hit the limit; its resend woke no process on the
  // fallback seat, ended in a second with nothing sent, and the next turn could not resume.
  it.live("resends a background task's wake as a prompt the fallback seat receives", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "wake",
        fallback: CODEX_MODEL_SELECTION,
        failures: { [CLAUDE_MODEL_SELECTION.model]: weeklyLimitFailure },
        expectedRuns: 2,
        sentBy: { createdBy: "agent", creationSource: "provider" },
      });
      assert.deepEqual(
        projection.runs.map((run) => [run.status, run.modelSelection.instanceId]),
        [
          ["failed", CLAUDE_MODEL_SELECTION.instanceId],
          ["completed", CODEX_MODEL_SELECTION.instanceId],
        ],
      );
      assert.deepEqual(
        captured.map((turn) => [turn.driver, turn.source]),
        [
          [CLAUDE_DRIVER, "agent/provider"],
          [CODEX_DRIVER, "agent/server"],
        ],
      );
      assert.isTrue(captured[1]?.text.endsWith(USER_TEXT));
    }),
  );

  it.live("counts a failure that names the weekly limit only in its text", () =>
    Effect.gen(function* () {
      const { projection } = yield* runScenario({
        name: "text-only",
        fallback: CODEX_MODEL_SELECTION,
        failures: { [CLAUDE_MODEL_SELECTION.model]: textOnlyLimitFailure },
        expectedRuns: 2,
      });
      assert.deepEqual(
        projection.runs.map((run) => [run.status, run.modelSelection.instanceId]),
        [
          ["failed", CLAUDE_MODEL_SELECTION.instanceId],
          ["completed", CODEX_MODEL_SELECTION.instanceId],
        ],
      );
    }),
  );

  it.live("does nothing without a fallback model", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "unset",
        fallback: null,
        failures: { [CLAUDE_MODEL_SELECTION.model]: weeklyLimitFailure },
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

  it.live("does nothing when the turn fails for another reason", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "server-error",
        fallback: CODEX_MODEL_SELECTION,
        failures: { [CLAUDE_MODEL_SELECTION.model]: serverFailure },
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

  it.live("falls back only once when the resend hits a limit too", () =>
    Effect.gen(function* () {
      const fallback = { instanceId: CLAUDE_MODEL_SELECTION.instanceId, model: "claude-opus-5-5" };
      const { projection, captured } = yield* runScenario({
        name: "limited-twice",
        fallback,
        failures: {
          [CLAUDE_MODEL_SELECTION.model]: weeklyLimitFailure,
          [fallback.model]: weeklyLimitFailure,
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

  it.live("carries on a delegated child whose seat is out, and its parent gets the result", () =>
    Effect.gen(function* () {
      const name = "child";
      const parentThreadId = ThreadId.make(`thread:limit-fallback:${name}:parent`);
      const cwd = yield* checkpointWorkspace(`limit-fallback-${name}`);
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${name}:create`),
          threadId: parentThreadId,
          projectId,
          createdBy: "user",
          creationSource: "web",
          title: "HALO owner",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const parentStart = yield* eventSink.latestSequence();
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${name}:send`),
          threadId: parentThreadId,
          messageId: MessageId.make(`${name}:user`),
          createdBy: "user",
          creationSource: "web",
          text: PARENT_TEXT,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        yield* eventSink.stream({ afterSequence: parentStart }).pipe(
          Stream.mapEffect(() => orchestrator.getThreadProjection(parentThreadId)),
          Stream.filter((projection) =>
            projection.providerTurns.some((turn) => turn.status === "running"),
          ),
          Stream.take(1),
          Stream.runDrain,
        );
        const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;

        const childStart = yield* eventSink.latestSequence();
        yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make(`${name}:delegate`),
          parentThreadId,
          parentRunId: parentRun.id,
          parentNodeId: parentRun.rootNodeId!,
          task: USER_TEXT,
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          completionWake: "always",
          createdBy: "agent",
          creationSource: "mcp",
        });
        const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
        const childThreadId = task.childThreadId!;
        yield* settle(childThreadId, childStart, 2);

        const child = yield* orchestrator.getThreadProjection(childThreadId);
        assert.deepEqual(
          child.runs.map((run) => [run.status, run.modelSelection.instanceId]),
          [
            ["failed", CLAUDE_MODEL_SELECTION.instanceId],
            ["completed", CODEX_MODEL_SELECTION.instanceId],
          ],
        );
        assert.deepEqual(child.thread.modelSelection, CODEX_MODEL_SELECTION);
        const settled = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
          (row) => row.id === task.id,
        );
        assert.equal(settled?.status, "completed");
        assert.equal(settled?.result, `${CODEX_DRIVER} answered`);
      }).pipe(
        Effect.provide(
          harness({
            name,
            fallback: CODEX_MODEL_SELECTION,
            failures: { [CLAUDE_MODEL_SELECTION.model]: weeklyLimitFailure },
            captured,
            cwd,
          }),
        ),
      );
    }),
  );

  // regression: an exhausted Antigravity seat fell back onto Claude Sonnet via Claude's
  // limitFallbackModelSelection, silently burning Claude weekly quota on Gemini/Helium turns.
  it.live("does not fall back Antigravity onto Claude when a usage limit hits", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "antigravity-no-claude-fallback",
        initialModelSelection: ANTIGRAVITY_MODEL_SELECTION,
        fallback: CLAUDE_MODEL_SELECTION,
        failures: { [ANTIGRAVITY_MODEL_SELECTION.model]: weeklyLimitFailure },
        expectedRuns: 1,
      });
      assert.deepEqual(
        projection.runs.map((run) => [run.status, run.modelSelection.instanceId]),
        [["failed", ANTIGRAVITY_MODEL_SELECTION.instanceId]],
      );
      assert.deepEqual(projection.thread.modelSelection, ANTIGRAVITY_MODEL_SELECTION);
      assert.deepEqual(
        captured.map((turn) => turn.driver),
        [ANTIGRAVITY_DRIVER],
      );
    }),
  );

  it.live("does not fall back Codex onto Claude when a usage limit hits", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "codex-no-claude-fallback",
        initialModelSelection: CODEX_MODEL_SELECTION,
        fallback: CLAUDE_MODEL_SELECTION,
        failures: { [CODEX_MODEL_SELECTION.model]: weeklyLimitFailure },
        expectedRuns: 1,
      });
      assert.deepEqual(
        projection.runs.map((run) => [run.status, run.modelSelection.instanceId]),
        [["failed", CODEX_MODEL_SELECTION.instanceId]],
      );
      assert.deepEqual(projection.thread.modelSelection, CODEX_MODEL_SELECTION);
      assert.deepEqual(
        captured.map((turn) => turn.driver),
        [CODEX_DRIVER],
      );
    }),
  );

  it.live("allows same-driver limit fallback for non-Claude providers", () =>
    Effect.gen(function* () {
      const { projection, captured } = yield* runScenario({
        name: "antigravity-same-driver-fallback",
        initialModelSelection: ANTIGRAVITY_MODEL_SELECTION,
        fallback: ANTIGRAVITY_BACKUP_MODEL_SELECTION,
        failures: { [ANTIGRAVITY_MODEL_SELECTION.model]: weeklyLimitFailure },
        expectedRuns: 2,
      });
      assert.deepEqual(
        projection.runs.map((run) => [run.status, run.modelSelection.instanceId]),
        [
          ["failed", ANTIGRAVITY_MODEL_SELECTION.instanceId],
          ["completed", ANTIGRAVITY_BACKUP_MODEL_SELECTION.instanceId],
        ],
      );
      assert.deepEqual(projection.thread.modelSelection, ANTIGRAVITY_BACKUP_MODEL_SELECTION);
      assert.deepEqual(
        captured.map((turn) => turn.driver),
        [ANTIGRAVITY_DRIVER, ANTIGRAVITY_DRIVER],
      );
    }),
  );
});
