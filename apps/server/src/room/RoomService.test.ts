import {
  EnvironmentId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  RoomHandle,
  RunId,
  ThreadId,
  TurnItemId,
  parseRoomMentions,
  resolveRoomUserTargets,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { buildLeadLiveShadowDigest, buildMemberWakePrompt } from "./RoomDeltaBuilder.ts";
import * as RoomService from "./RoomService.ts";
import * as RoomStore from "./RoomStore.ts";

const ENV_ID = EnvironmentId.make("env-test");
const PROJECT_ID = ProjectId.make("proj-halo");
const LEAD_THREAD_ID = ThreadId.make("thread-halo-lead");
const ASTRA_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-6.3-astra",
};
const NEON_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("antigravity"),
  model: "gemini-4-neon",
};

function makeLeadThread(): OrchestrationV2AppThread {
  return {
    id: LEAD_THREAD_ID,
    projectId: PROJECT_ID,
    title: "HALO Auth Refactor",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: ASTRA_MODEL,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feat/halo-auth",
    worktreePath: "/tmp/halo-wt",
  } as unknown as OrchestrationV2AppThread;
}

function makeLeadLiveRun(): OrchestrationV2Run {
  return {
    id: RunId.make("run-lead-1"),
    threadId: LEAD_THREAD_ID,
    ordinal: 1,
    status: "running",
  } as unknown as OrchestrationV2Run;
}

function makeLeadTurnItems(): OrchestrationV2TurnItem[] {
  const runId = RunId.make("run-lead-1");
  return [
    {
      id: TurnItemId.make("item-1"),
      runId,
      type: "user_message",
      text: "Refactor HALO session auth to rotate refresh tokens safely without race conditions.",
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("item-2"),
      runId,
      type: "file_change",
      fileName: "src/auth/session.ts",
      status: "completed",
      changes: [{ path: "src/auth/session.ts" }],
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("item-3"),
      runId,
      type: "command_execution",
      input: "pnpm test src/auth/session.test.ts",
      status: "completed",
      exitCode: 1,
    } as unknown as OrchestrationV2TurnItem,
  ];
}

function makeHarness() {
  const createdThreads = new Map<ThreadId, OrchestrationV2AppThread>([
    [LEAD_THREAD_ID, makeLeadThread()],
  ]);
  const runsByThread = new Map<ThreadId, OrchestrationV2Run[]>([
    [LEAD_THREAD_ID, [makeLeadLiveRun()]],
  ]);
  const itemsByThread = new Map<ThreadId, OrchestrationV2TurnItem[]>([
    [LEAD_THREAD_ID, makeLeadTurnItems()],
  ]);
  const sentMessages: Array<{
    readonly threadId: ThreadId;
    readonly text: string;
    readonly mode: string;
    readonly createdBy: string;
  }> = [];
  const interruptedThreads: ThreadId[] = [];

  const mockThreads = Layer.succeed(ThreadManagement.ThreadManagementService, {
    getThreadRecords: (threadId: ThreadId) => {
      const thread = createdThreads.get(threadId);
      if (thread === undefined) {
        return Effect.fail(new Error(`Thread ${threadId} missing`) as never);
      }
      return Effect.succeed({
        thread,
        runs: runsByThread.get(threadId) ?? [],
        turnItems: itemsByThread.get(threadId) ?? [],
      } as never);
    },
    dispatch: (command: { readonly type: string } & Record<string, unknown>) => {
      if (command.type === "thread.create") {
        const threadId = command.threadId as ThreadId;
        createdThreads.set(threadId, {
          id: threadId,
          projectId: command.projectId as ProjectId,
          title: command.title as string,
          providerInstanceId: (command.modelSelection as ModelSelection).instanceId,
          modelSelection: command.modelSelection as ModelSelection,
          runtimeMode: command.runtimeMode,
          interactionMode: command.interactionMode,
          branch: command.branch,
          worktreePath: command.worktreePath,
        } as unknown as OrchestrationV2AppThread);
        runsByThread.set(threadId, []);
        itemsByThread.set(threadId, []);
      }
      return Effect.succeed({ sequence: 1, storedEvents: [] } as never);
    },
    sendToThread: (input: {
      readonly threadId: ThreadId;
      readonly text: string;
      readonly mode: string;
      readonly createdBy: string;
    }) => {
      sentMessages.push({
        threadId: input.threadId,
        text: input.text,
        mode: input.mode,
        createdBy: input.createdBy,
      });
      return Effect.succeed({ sequence: 1 } as never);
    },
    interruptThread: (input: { readonly threadId: ThreadId }) => {
      interruptedThreads.push(input.threadId);
      return Effect.succeed({ type: "interrupt_requested" } as never);
    },
  } as unknown as ThreadManagement.ThreadManagementServiceShape);

  const makeLayer = Effect.gen(function* () {
    const eventBus = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
    const mockEventSink = Layer.succeed(EventSink.EventSinkV2, {
      stream: () => Stream.fromPubSub(eventBus),
    } as unknown as EventSink.EventSinkV2Shape);
    const mockEnv = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(ENV_ID),
    });
    const serviceLayer = RoomService.layer.pipe(
      Layer.provideMerge(RoomStore.layerMemory),
      Layer.provide(mockThreads),
      Layer.provide(mockEventSink),
      Layer.provide(mockEnv),
      Layer.provide(NodeCrypto.layer),
    );
    return {
      serviceLayer,
      eventBus,
      createdThreads,
      runsByThread,
      itemsByThread,
      sentMessages,
      interruptedThreads,
    };
  });

  return makeLayer;
}

it("parses @handles, @groups, @all, and urgent !@lead mentions while protecting letCook lead", () => {
  const parsed = parseRoomMentions("yo @neon-1 check this and !@lead stop if broken");
  expect(parsed.handles).toEqual(["neon-1", "lead"]);
  expect(parsed.urgentSteerHandles).toEqual(["lead"]);

  const members = [
    { handle: "lead", role: "lead" as const, groups: ["codex"], letCook: true },
    { handle: "neon-1", role: "advisor" as const, groups: ["bench", "neons"], letCook: false },
    { handle: "neon-2", role: "reviewer" as const, groups: ["bench", "neons"], letCook: false },
  ];

  // Glass-wall single target: only neon-1 wakes; lead + neon-2 stay asleep.
  const single = resolveRoomUserTargets({ members, text: "@neon-1 what is lead missing?" });
  expect(single.targetHandles).toEqual(["neon-1"]);
  expect(single.sleepingHandles).toEqual(["lead", "neon-2"]);

  // Group alias fanout: wakes both neons, keeps lead asleep.
  const fanout = resolveRoomUserTargets({ members, text: "@neons compare approaches" });
  expect(fanout.targetHandles).toEqual(["neon-1", "neon-2"]);
  expect(fanout.sleepingHandles).toEqual(["lead"]);

  // @all skips lead while letCook is ON.
  const allSafe = resolveRoomUserTargets({ members, text: "@all sanity check" });
  expect(allSafe.targetHandles).toEqual(["neon-1", "neon-2"]);
  expect(allSafe.sleepingHandles).toEqual(["lead"]);
});

it("builds live mid-turn shadow digest of a cooking lead", () => {
  const { digest, activeSummary } = buildLeadLiveShadowDigest({
    leadMember: {
      handle: "lead" as RoomHandle,
      threadId: LEAD_THREAD_ID,
      letCook: true,
    },
    thread: makeLeadThread(),
    runs: [makeLeadLiveRun()],
    turnItems: makeLeadTurnItems(),
  });
  expect(digest).toContain("COOKING");
  expect(digest).toContain("rotate refresh tokens");
  expect(digest).toContain("src/auth/session.ts");
  expect(digest).toContain("exit=1");
  expect(digest).toContain(`t3_thread_read({ threadId: "${LEAD_THREAD_ID}"`);
  expect(activeSummary).toContain("Command [exit=1]");
});

it.effect(
  "enforces Visibility != Wake, private DM isolation, read-only bench, and anti-spam physics",
  () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* Effect.gen(function* () {
        const rooms = yield* RoomService.RoomService;
        yield* rooms.startObserver();

        // 1. Promote cooking HALO thread -> Room with 2 read-only Neons.
        const promoted = yield* rooms.promoteThread({
          threadId: LEAD_THREAD_ID,
          title: "HALO Auth War Room",
          wakePolicy: "human_only",
          initialMembers: [
            { handle: "neon-1" as RoomHandle, modelSelection: NEON_MODEL, role: "advisor" },
            { handle: "neon-2" as RoomHandle, modelSelection: NEON_MODEL, role: "reviewer" },
          ],
        });

        expect(promoted.members.length).toBe(3);
        const lead = promoted.members.find((m) => m.handle === "lead")!;
        const neon1 = promoted.members.find((m) => m.handle === "neon-1")!;
        const neon2 = promoted.members.find((m) => m.handle === "neon-2")!;
        expect(lead.letCook).toBe(true);
        expect(lead.status).toBe("cooking");
        expect(neon1.writeAccess).toBe("read_only");
        expect(neon2.writeAccess).toBe("read_only");
        // Bench threads must be created in plan mode on lead's worktree while keeping lead's runtimeMode so MCP reads never hang on hidden approvals.
        const neon1Thread = harness.createdThreads.get(neon1.threadId)!;
        expect(neon1Thread.interactionMode).toBe("plan");
        expect(neon1Thread.runtimeMode).toBe("full-access");
        expect(neon1Thread.worktreePath).toBe("/tmp/halo-wt");
        expect(harness.sentMessages.length).toBe(0);

        // 2. Glass-Wall DM to @neon-1: ONLY neon-1 wakes, receives live @lead shadow digest, lead & neon-2 stay asleep ($0).
        const post1 = yield* rooms.postUserMessage({
          roomId: promoted.room.id,
          text: "@neon-1 what is @lead missing in session.ts?",
          visibility: "room",
        });
        expect(post1.wokenHandles).toEqual(["neon-1"]);
        expect(harness.sentMessages.length).toBe(1);
        expect(harness.sentMessages[0]!.threadId).toBe(neon1.threadId);
        expect(harness.sentMessages[0]!.text).toContain("READ-ONLY");
        expect(harness.sentMessages[0]!.text).toContain("src/auth/session.ts");
        expect(harness.sentMessages[0]!.text).toContain("rotate refresh tokens");

        // 3. Private DM to @neon-1 must NOT leak into @neon-2's delta when @neon-2 later wakes.
        yield* rooms.postUserMessage({
          roomId: promoted.room.id,
          text: "secret tangent: maybe rewrite auth in Rust later",
          toHandles: ["neon-1" as RoomHandle],
          visibility: "private",
        });

        // 4. Wake @neon-2: sees the Glass-Wall message (#2), does NOT see the Private DM (#3).
        yield* rooms.postUserMessage({
          roomId: promoted.room.id,
          text: "@neon-2 what leverage are we leaving on the table?",
          visibility: "room",
        });
        const neon2Wake = harness.sentMessages.at(-1)!;
        expect(neon2Wake.threadId).toBe(neon2.threadId);
        expect(neon2Wake.text).toContain("what is @lead missing in session.ts?");
        expect(neon2Wake.text).not.toContain("rewrite auth in Rust");

        // 5. Anti-spam physics: under human_only, agentPost with wake='respect_policy' wakes NOBODY -> proposal!
        const blocked = yield* rooms.agentPost({
          roomId: promoted.room.id,
          callerThreadId: neon1.threadId,
          text: "Found a token replay race! Suggesting @neon-2 double-check.",
          toHandles: ["neon-2"],
          wakeMode: "respect_policy",
        });
        expect(blocked.wokenHandles).toEqual([]);
        expect(blocked.proposedHandles).toEqual(["neon-2"]);
        expect(blocked.entry.kind).toBe("handoff_proposal");

        // 6. User approves proposal -> wakes @neon-2.
        const countBeforeApprove = harness.sentMessages.length;
        const approved = yield* rooms.approveProposal({
          roomId: promoted.room.id,
          entryId: blocked.entry.id,
        });
        expect(approved.wokenHandles).toEqual(["neon-2"]);
        expect(harness.sentMessages.length).toBe(countBeforeApprove + 1);

        // 7. Bench-only mode with hopBudget=1: neon-1 wakes neon-2 once, second hop held, lead ALWAYS protected by letCook.
        yield* rooms.updateRoom({
          roomId: promoted.room.id,
          wakePolicy: "bench_only",
          hopBudgetPerHumanTurn: 1,
        });
        const benchHop1 = yield* rooms.agentPost({
          roomId: promoted.room.id,
          callerThreadId: neon1.threadId,
          text: "Hey @neon-2 verify token expiry edge case",
          toHandles: ["neon-2"],
          wakeMode: "respect_policy",
        });
        expect(benchHop1.wokenHandles).toEqual(["neon-2"]);

        const benchHop2 = yield* rooms.agentPost({
          roomId: promoted.room.id,
          callerThreadId: neon2.threadId,
          text: "Back to @neon-1",
          toHandles: ["neon-1"],
          wakeMode: "respect_policy",
        });
        expect(benchHop2.wokenHandles).toEqual([]);
        expect(benchHop2.proposedHandles).toEqual(["neon-1"]);

        // Agent trying to steer @lead while letCook=true is blocked & held as proposal.
        const agentFeed = yield* rooms.agentFeedLead({
          roomId: promoted.room.id,
          callerThreadId: neon1.threadId,
          summary: "Use atomic CAS on token family row.",
          mode: "steer",
          pinToWhiteboard: true,
        });
        expect(agentFeed.appliedMode).toBe("queue_on_finish");
        expect(agentFeed.entry.wokenHandles).toEqual([]);
        expect(agentFeed.entry.proposedWakeHandles).toEqual(["lead"]);
        expect(agentFeed.snapshot.room.whiteboard).toContain("atomic CAS");

        // 8. Parallel fanout (@neons): wakes both neons with shared fanoutClusterId; lead untouched.
        const fanoutRes = yield* rooms.postUserMessage({
          roomId: promoted.room.id,
          text: "@neons give me 2 competing fix designs",
        });
        expect(fanoutRes.wokenHandles).toEqual(["neon-1", "neon-2"]);
        expect(fanoutRes.entry.fanoutClusterId).not.toBeNull();

        // 9. User Feed -> @lead (queue_on_finish) dispatches mode="queue" to @lead without interrupting.
        const leadFeed = yield* rooms.feedLead({
          roomId: promoted.room.id,
          summary: "Adopt CAS lock on refresh token rotation.",
          mode: "queue_on_finish",
          pinToWhiteboard: true,
        });
        expect(leadFeed.appliedMode).toBe("queue_on_finish");
        const lastSent = harness.sentMessages.at(-1)!;
        expect(lastSent.threadId).toBe(LEAD_THREAD_ID);
        expect(lastSent.mode).toBe("queue");

        // 10. Stop Room interrupts all member threads.
        const stopped = yield* rooms.stopRoom({ roomId: promoted.room.id });
        expect(stopped.interruptedHandles).toEqual(["lead", "neon-1", "neon-2"]);
        expect(harness.interruptedThreads).toEqual([
          LEAD_THREAD_ID,
          neon1.threadId,
          neon2.threadId,
        ]);

        // Verify buildMemberWakePrompt omits already-seen entries cleanly.
        const cleanPrompt = buildMemberWakePrompt({
          room: leadFeed.snapshot.room,
          targetMember: neon1,
          members: leadFeed.snapshot.members,
          unreadEntries: [],
          leadShadowDigest: leadFeed.snapshot.leadLiveDigest,
          triggerSender: "user",
          triggerVisibility: "room",
          triggerText: "ping",
          isFirstRoomTurn: false,
        });
        expect(cleanPrompt).toContain("Pinned Room Whiteboard:");
        expect(cleanPrompt).toContain("atomic CAS");
      }).pipe(Effect.provide(harness.serviceLayer));
    }),
);
