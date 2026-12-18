import {
  NonNegativeInt,
  OrchestratorMcpFailure,
  OrchestratorMcpModelSelection,
  PositiveInt,
  RoomAgentWakeMode,
  RoomFeedLeadMode,
  RoomHandle,
  RoomId,
  RoomMemberRole,
  RoomVisibility,
  RoomWakePolicy,
  RoomWriteAccess,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const baseDeps = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
];

const RoomManageMemberSpec = Schema.Struct({
  handle: RoomHandle,
  modelSelection: Schema.optional(OrchestratorMcpModelSelection),
  role: Schema.optional(RoomMemberRole),
  rolePrompt: Schema.optional(Schema.String),
  groups: Schema.optional(Schema.Array(RoomHandle)),
  writeAccess: Schema.optional(RoomWriteAccess),
  /** Optional first task to wake this newly spawned member immediately (keeps @lead asleep). */
  initialPrompt: Schema.optional(TrimmedNonEmptyString),
});

/**
 * Available on EVERY T3 thread so the user can just talk to any agent ("turn this into a room
 * and spin up 2 Neons to check what we're missing without waking @lead") and the agent sets up
 * and customizes the entire Glass-Wall Room with zero manual UI forms.
 */
const RoomManageTool = Tool.make("t3_room_manage", {
  description:
    "Create, spawn into, or configure a Glass-Wall T3 Room from any thread. If not in a room yet, promotes this thread (or `leadThreadId` as @lead [Let Cook ON], attaching this thread as an advisor) into a Room. Supports spawning read-only bench advisors (`addMembers`, optionally with `initialPrompt`), updating `whiteboard`, `rules`, `wakePolicy` (`human_only`|`bench_only`|`assisted`), `hopBudgetPerHumanTurn`, `setLetCook`, `removeHandle`, or `stopRoom`. Room members automatically inherit live @lead shadow context and Glass-Wall messages without waking sleeping agents.",
  parameters: Schema.Struct({
    leadThreadId: Schema.optional(ThreadId),
    title: Schema.optional(TrimmedNonEmptyString),
    whiteboard: Schema.optional(Schema.String),
    rules: Schema.optional(Schema.String),
    wakePolicy: Schema.optional(RoomWakePolicy),
    hopBudgetPerHumanTurn: Schema.optional(NonNegativeInt),
    setLetCook: Schema.optional(
      Schema.Struct({
        handle: RoomHandle,
        letCook: Schema.Boolean,
      }),
    ),
    addMembers: Schema.optional(Schema.Array(RoomManageMemberSpec)),
    removeHandle: Schema.optional(RoomHandle),
    stopRoom: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    roomId: RoomId,
    title: Schema.String,
    wakePolicy: RoomWakePolicy,
    hopBudgetPerHumanTurn: NonNegativeInt,
    members: Schema.Array(
      Schema.Struct({
        handle: Schema.String,
        role: RoomMemberRole,
        threadId: Schema.String,
        link: Schema.String,
        writeAccess: RoomWriteAccess,
        letCook: Schema.Boolean,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: baseDeps,
})
  .annotate(Tool.Title, "Create or manage a T3 Room")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RoomReadTool = Tool.make("t3_room_read", {
  description:
    "Read your T3 Room: roster (handles, roles, live status, threadIds), pinned whiteboard, custom rules, wake policy, live lead activity digest, and ledger entries after `afterSeq`.",
  parameters: Schema.Struct({
    afterSeq: Schema.optional(NonNegativeInt),
    limit: Schema.optional(PositiveInt),
  }),
  success: Schema.Struct({
    roomId: RoomId,
    title: Schema.String,
    yourHandle: Schema.String,
    wakePolicy: RoomWakePolicy,
    hopBudgetRemaining: NonNegativeInt,
    rules: Schema.String,
    whiteboard: Schema.String,
    leadLiveDigest: Schema.NullOr(Schema.String),
    members: Schema.Array(
      Schema.Struct({
        handle: Schema.String,
        role: RoomMemberRole,
        groups: Schema.Array(Schema.String),
        threadId: Schema.String,
        writeAccess: RoomWriteAccess,
        letCook: Schema.Boolean,
        status: Schema.String,
        activeRunSummary: Schema.NullOr(Schema.String),
      }),
    ),
    entries: Schema.Array(
      Schema.Struct({
        seq: PositiveInt,
        kind: Schema.String,
        fromHandle: Schema.String,
        toHandles: Schema.Array(Schema.String),
        wokenHandles: Schema.Array(Schema.String),
        visibility: RoomVisibility,
        text: Schema.String,
        createdAt: Schema.String,
      }),
    ),
    latestSeq: NonNegativeInt,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: baseDeps,
})
  .annotate(Tool.Title, "Read your T3 Room")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideRoom);

const RoomPostTool = Tool.make("t3_room_post", {
  description:
    "Post a finding, critique, or handoff to your T3 Room Ledger. Default `wake: 'none'` posts passively (zero spam; others see it on their next wake). `wake: 'propose'` asks the user for approval. `wake: 'respect_policy'` wakes non-letCook targets only when room policy and hop budget allow.",
  parameters: Schema.Struct({
    text: TrimmedNonEmptyString,
    toHandles: Schema.optional(Schema.Array(RoomHandle)),
    visibility: Schema.optional(RoomVisibility),
    wake: Schema.optional(RoomAgentWakeMode),
  }),
  success: Schema.Struct({
    seq: PositiveInt,
    wokenHandles: Schema.Array(Schema.String),
    proposedHandles: Schema.Array(Schema.String),
    policyNote: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: baseDeps,
})
  .annotate(Tool.Title, "Post to your T3 Room")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideRoom);

const RoomFeedLeadTool = Tool.make("t3_room_feed_lead", {
  description:
    "Synthesize and deliver findings to the Room @lead. `passive_pin` pins to whiteboard & ledger without waking; `queue_on_finish` queues for @lead's next turn (or proposes approval when @lead has Let Cook ON); `steer` is blocked while @lead has Let Cook ON.",
  parameters: Schema.Struct({
    summary: TrimmedNonEmptyString,
    mode: RoomFeedLeadMode,
    pinToWhiteboard: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    seq: PositiveInt,
    appliedMode: RoomFeedLeadMode,
    wokenHandles: Schema.Array(Schema.String),
    proposedHandles: Schema.Array(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: baseDeps,
})
  .annotate(Tool.Title, "Feed findings to the Room lead")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideRoom);

export const RoomToolkit = Toolkit.make(
  RoomManageTool,
  RoomReadTool,
  RoomPostTool,
  RoomFeedLeadTool,
);
