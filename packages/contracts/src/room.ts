import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const RoomId = TrimmedNonEmptyString.pipe(Schema.brand("RoomId"));
export type RoomId = typeof RoomId.Type;

export const RoomMemberId = TrimmedNonEmptyString.pipe(Schema.brand("RoomMemberId"));
export type RoomMemberId = typeof RoomMemberId.Type;

export const RoomEntryId = TrimmedNonEmptyString.pipe(Schema.brand("RoomEntryId"));
export type RoomEntryId = typeof RoomEntryId.Type;

export const RoomHandle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(32),
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*$/),
);
export type RoomHandle = typeof RoomHandle.Type;

export const RoomWakePolicy = Schema.Literals(["human_only", "bench_only", "assisted"]);
export type RoomWakePolicy = typeof RoomWakePolicy.Type;

export const RoomMemberRole = Schema.Literals(["lead", "advisor", "reviewer", "scout", "builder"]);
export type RoomMemberRole = typeof RoomMemberRole.Type;

export const RoomWriteAccess = Schema.Literals(["read_write", "read_only"]);
export type RoomWriteAccess = typeof RoomWriteAccess.Type;

export const RoomVisibility = Schema.Literals(["room", "private"]);
export type RoomVisibility = typeof RoomVisibility.Type;

export const RoomDeliveryGear = Schema.Literals(["normal", "queue_digest", "steer"]);
export type RoomDeliveryGear = typeof RoomDeliveryGear.Type;

export const RoomAgentWakeMode = Schema.Literals(["none", "propose", "respect_policy"]);
export type RoomAgentWakeMode = typeof RoomAgentWakeMode.Type;

export const RoomFeedLeadMode = Schema.Literals(["passive_pin", "queue_on_finish", "steer"]);
export type RoomFeedLeadMode = typeof RoomFeedLeadMode.Type;

export const RoomEntryKind = Schema.Literals([
  "user_message",
  "agent_reply",
  "lead_milestone",
  "handoff_proposal",
  "whiteboard_update",
  "system",
]);
export type RoomEntryKind = typeof RoomEntryKind.Type;

export const RoomMemberActivityStatus = Schema.Literals(["cooking", "working", "idle", "error"]);
export type RoomMemberActivityStatus = typeof RoomMemberActivityStatus.Type;

export const ROOM_WHITEBOARD_MAX_CHARS = 8_000;
export const ROOM_RULES_MAX_CHARS = 4_000;
export const ROOM_ROLE_PROMPT_MAX_CHARS = 2_000;
export const ROOM_MESSAGE_MAX_CHARS = 100_000;

export const Room = Schema.Struct({
  id: RoomId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  leadMemberId: RoomMemberId,
  whiteboard: Schema.String,
  rules: Schema.String,
  wakePolicy: RoomWakePolicy,
  hopBudgetPerHumanTurn: NonNegativeInt,
  hopsUsedSinceHuman: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
});
export type Room = typeof Room.Type;

export const RoomMember = Schema.Struct({
  id: RoomMemberId,
  roomId: RoomId,
  handle: RoomHandle,
  groups: Schema.Array(RoomHandle),
  role: RoomMemberRole,
  rolePrompt: Schema.String,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  writeAccess: RoomWriteAccess,
  /** When true, no other agent can wake or steer this member (e.g., let @lead cook undisturbed). */
  letCook: Schema.Boolean,
  lastSeenRoomSeq: NonNegativeInt,
  createdAt: IsoDateTime,
});
export type RoomMember = typeof RoomMember.Type;

export const RoomMemberLiveView = Schema.Struct({
  ...RoomMember.fields,
  threadTitle: Schema.String,
  modelSelection: Schema.NullOr(ModelSelection),
  status: RoomMemberActivityStatus,
  activeRunSummary: Schema.NullOr(Schema.String),
  unreadCount: NonNegativeInt,
  worktreePath: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
});
export type RoomMemberLiveView = typeof RoomMemberLiveView.Type;

export const RoomEntry = Schema.Struct({
  seq: PositiveInt,
  id: RoomEntryId,
  roomId: RoomId,
  kind: RoomEntryKind,
  fromHandle: Schema.String,
  toHandles: Schema.Array(Schema.String),
  wokenHandles: Schema.Array(Schema.String),
  proposedWakeHandles: Schema.Array(Schema.String),
  proposalApprovedAt: Schema.NullOr(IsoDateTime),
  visibility: RoomVisibility,
  fanoutClusterId: Schema.NullOr(Schema.String),
  sourceThreadId: Schema.NullOr(ThreadId),
  sourceRunId: Schema.NullOr(RunId),
  text: Schema.String,
  createdAt: IsoDateTime,
});
export type RoomEntry = typeof RoomEntry.Type;

export const RoomSnapshot = Schema.Struct({
  room: Room,
  members: Schema.Array(RoomMemberLiveView),
  entries: Schema.Array(RoomEntry),
  latestSeq: NonNegativeInt,
  leadLiveDigest: Schema.NullOr(Schema.String),
});
export type RoomSnapshot = typeof RoomSnapshot.Type;

export const RoomSummary = Schema.Struct({
  room: Room,
  memberCount: NonNegativeInt,
  workingCount: NonNegativeInt,
  latestSeq: NonNegativeInt,
  leadThreadId: Schema.NullOr(ThreadId),
  memberThreadIds: Schema.Array(ThreadId),
});
export type RoomSummary = typeof RoomSummary.Type;

export const RoomInitialMemberSpec = Schema.Struct({
  handle: RoomHandle,
  modelSelection: ModelSelection,
  role: Schema.optional(RoomMemberRole),
  groups: Schema.optional(Schema.Array(RoomHandle)),
  rolePrompt: Schema.optional(Schema.String.check(Schema.isMaxLength(ROOM_ROLE_PROMPT_MAX_CHARS))),
  writeAccess: Schema.optional(RoomWriteAccess),
  letCook: Schema.optional(Schema.Boolean),
});
export type RoomInitialMemberSpec = typeof RoomInitialMemberSpec.Type;

export const RoomsListInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  includeArchived: Schema.optional(Schema.Boolean),
});
export type RoomsListInput = typeof RoomsListInput.Type;

export const RoomsListResult = Schema.Struct({
  rooms: Schema.Array(RoomSummary),
});
export type RoomsListResult = typeof RoomsListResult.Type;

export const RoomsGetInput = Schema.Struct({
  roomId: RoomId,
  afterSeq: Schema.optional(NonNegativeInt),
  limit: Schema.optional(PositiveInt),
});
export type RoomsGetInput = typeof RoomsGetInput.Type;

export const RoomsForThreadInput = Schema.Struct({
  threadId: ThreadId,
});
export type RoomsForThreadInput = typeof RoomsForThreadInput.Type;

export const RoomsForThreadResult = Schema.Struct({
  room: Schema.NullOr(RoomSummary),
});
export type RoomsForThreadResult = typeof RoomsForThreadResult.Type;

export const RoomsSubscribeInput = Schema.Struct({
  roomId: Schema.optional(RoomId),
  threadId: Schema.optional(ThreadId),
});
export type RoomsSubscribeInput = typeof RoomsSubscribeInput.Type;

export const RoomStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    rooms: Schema.Array(RoomSummary),
    detail: Schema.NullOr(RoomSnapshot),
  }),
  Schema.Struct({
    type: Schema.Literal("room_updated"),
    roomId: RoomId,
    rooms: Schema.Array(RoomSummary),
    detail: Schema.NullOr(RoomSnapshot),
  }),
]);
export type RoomStreamEvent = typeof RoomStreamEvent.Type;

export const RoomsPromoteThreadInput = Schema.Struct({
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  leadHandle: Schema.optional(RoomHandle),
  rules: Schema.optional(Schema.String.check(Schema.isMaxLength(ROOM_RULES_MAX_CHARS))),
  whiteboard: Schema.optional(Schema.String.check(Schema.isMaxLength(ROOM_WHITEBOARD_MAX_CHARS))),
  wakePolicy: Schema.optional(RoomWakePolicy),
  hopBudgetPerHumanTurn: Schema.optional(NonNegativeInt),
  initialMembers: Schema.optional(Schema.Array(RoomInitialMemberSpec)),
});
export type RoomsPromoteThreadInput = typeof RoomsPromoteThreadInput.Type;

export const RoomsAddMemberInput = Schema.Struct({
  roomId: RoomId,
  handle: RoomHandle,
  modelSelection: Schema.optional(ModelSelection),
  /** Attach an existing thread instead of creating a fresh one. */
  threadId: Schema.optional(ThreadId),
  role: Schema.optional(RoomMemberRole),
  groups: Schema.optional(Schema.Array(RoomHandle)),
  rolePrompt: Schema.optional(Schema.String.check(Schema.isMaxLength(ROOM_ROLE_PROMPT_MAX_CHARS))),
  writeAccess: Schema.optional(RoomWriteAccess),
  letCook: Schema.optional(Schema.Boolean),
});
export type RoomsAddMemberInput = typeof RoomsAddMemberInput.Type;

export const RoomsUpdateMemberInput = Schema.Struct({
  roomId: RoomId,
  memberId: RoomMemberId,
  handle: Schema.optional(RoomHandle),
  role: Schema.optional(RoomMemberRole),
  groups: Schema.optional(Schema.Array(RoomHandle)),
  rolePrompt: Schema.optional(Schema.String.check(Schema.isMaxLength(ROOM_ROLE_PROMPT_MAX_CHARS))),
  writeAccess: Schema.optional(RoomWriteAccess),
  letCook: Schema.optional(Schema.Boolean),
});
export type RoomsUpdateMemberInput = typeof RoomsUpdateMemberInput.Type;

export const RoomsRemoveMemberInput = Schema.Struct({
  roomId: RoomId,
  memberId: RoomMemberId,
});
export type RoomsRemoveMemberInput = typeof RoomsRemoveMemberInput.Type;

export const RoomsUpdateInput = Schema.Struct({
  roomId: RoomId,
  title: Schema.optional(TrimmedNonEmptyString),
  whiteboard: Schema.optional(Schema.String.check(Schema.isMaxLength(ROOM_WHITEBOARD_MAX_CHARS))),
  rules: Schema.optional(Schema.String.check(Schema.isMaxLength(ROOM_RULES_MAX_CHARS))),
  wakePolicy: Schema.optional(RoomWakePolicy),
  hopBudgetPerHumanTurn: Schema.optional(NonNegativeInt),
});
export type RoomsUpdateInput = typeof RoomsUpdateInput.Type;

export const RoomsPostMessageInput = Schema.Struct({
  roomId: RoomId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(ROOM_MESSAGE_MAX_CHARS)),
  /** Explicit member handles or group aliases to wake. Merged with inline @mentions. */
  toHandles: Schema.optional(Schema.Array(RoomHandle)),
  visibility: Schema.optional(RoomVisibility),
  deliveryGear: Schema.optional(RoomDeliveryGear),
});
export type RoomsPostMessageInput = typeof RoomsPostMessageInput.Type;

export const RoomsPostMessageResult = Schema.Struct({
  entry: RoomEntry,
  wokenHandles: Schema.Array(Schema.String),
  skippedBusyHandles: Schema.Array(Schema.String),
  snapshot: RoomSnapshot,
});
export type RoomsPostMessageResult = typeof RoomsPostMessageResult.Type;

export const RoomsFeedLeadInput = Schema.Struct({
  roomId: RoomId,
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(ROOM_MESSAGE_MAX_CHARS)),
  mode: RoomFeedLeadMode,
  pinToWhiteboard: Schema.optional(Schema.Boolean),
});
export type RoomsFeedLeadInput = typeof RoomsFeedLeadInput.Type;

export const RoomsFeedLeadResult = Schema.Struct({
  entry: RoomEntry,
  appliedMode: RoomFeedLeadMode,
  snapshot: RoomSnapshot,
});
export type RoomsFeedLeadResult = typeof RoomsFeedLeadResult.Type;

export const RoomsApproveProposalInput = Schema.Struct({
  roomId: RoomId,
  entryId: RoomEntryId,
});
export type RoomsApproveProposalInput = typeof RoomsApproveProposalInput.Type;

export const RoomsStopInput = Schema.Struct({
  roomId: RoomId,
});
export type RoomsStopInput = typeof RoomsStopInput.Type;

export const RoomsStopResult = Schema.Struct({
  interruptedHandles: Schema.Array(Schema.String),
  snapshot: RoomSnapshot,
});
export type RoomsStopResult = typeof RoomsStopResult.Type;

export const RoomsArchiveInput = Schema.Struct({
  roomId: RoomId,
  archived: Schema.Boolean,
});
export type RoomsArchiveInput = typeof RoomsArchiveInput.Type;

export class RoomServiceError extends Schema.TaggedError<RoomServiceError>()("RoomServiceError", {
  code: Schema.Literals([
    "not_found",
    "conflict",
    "invalid_input",
    "policy_blocked",
    "orchestration_error",
    "storage_error",
  ]),
  message: Schema.String,
}) {}

export interface ParsedRoomMentions {
  readonly leadingHandles: ReadonlyArray<string>;
  readonly handles: ReadonlyArray<string>;
  readonly urgentSteerHandles: ReadonlyArray<string>;
  readonly mentionsAll: boolean;
}

const ROOM_MENTION_RE = /(?:^|[\s([{"'])(!?)@([a-z0-9][a-z0-9_-]{0,31})(?=$|[\s,.:;!?)\]}"'])/gi;
const LEADING_MENTION_RE = /^\s*(!?)@([a-z0-9][a-z0-9_-]{0,31})(?:[,:\s]+|$)/i;

/**
 * Extracts explicit `@handle`, `@group`, `@all`, and urgent `!@handle` mentions from room message text.
 * Distinguishes leading address mentions (`@neon-1 what is @lead missing?`) from mid-sentence references
 * so talking *about* a cooking `@lead` never accidentally wakes `@lead`.
 */
export function parseRoomMentions(text: string): ParsedRoomMentions {
  const leadingHandles = new Set<string>();
  const handles = new Set<string>();
  const urgentSteerHandles = new Set<string>();
  let mentionsAll = false;

  // 1. Parse contiguous leading address prefix (e.g., "@neon-1, @neon-2: check what @lead did").
  let cursor = text;
  while (cursor.length > 0) {
    const match = LEADING_MENTION_RE.exec(cursor);
    if (match === null) break;
    const bang = match[1] === "!";
    const raw = (match[2] ?? "").toLowerCase();
    if (raw === "all" || raw === "everyone") {
      mentionsAll = true;
    } else if (raw.length > 0) {
      leadingHandles.add(raw);
      if (bang) urgentSteerHandles.add(raw);
    }
    cursor = cursor.slice(match[0].length);
  }

  // 2. Scan all mentions for inline fallback and urgent `!@handle` overrides.
  ROOM_MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null = ROOM_MENTION_RE.exec(text);
  while (match !== null) {
    const bang = match[1] === "!";
    const raw = (match[2] ?? "").toLowerCase();
    if (raw === "all" || raw === "everyone") {
      mentionsAll = true;
    } else if (raw.length > 0) {
      handles.add(raw);
      if (bang) urgentSteerHandles.add(raw);
    }
    match = ROOM_MENTION_RE.exec(text);
  }

  return {
    leadingHandles: [...leadingHandles],
    handles: [...handles],
    urgentSteerHandles: [...urgentSteerHandles],
    mentionsAll,
  };
}

export interface RoomTargetResolutionMember {
  readonly handle: string;
  readonly role: RoomMemberRole;
  readonly groups: ReadonlyArray<string>;
  readonly letCook: boolean;
  readonly status?: RoomMemberActivityStatus;
}

export interface ResolvedRoomTargets {
  /** Concrete member handles addressed (and woken for human messages). */
  readonly targetHandles: ReadonlyArray<string>;
  /** Handles explicitly flagged with `!@handle` for urgent mid-turn steer. */
  readonly steerHandles: ReadonlyArray<string>;
  /** Members that stay completely asleep ($0 tokens, receive delta on next wake). */
  readonly sleepingHandles: ReadonlyArray<string>;
}

/**
 * Resolves explicit pills and leading/inline `@handle`/`@group`/`@all`/`!@lead` tokens.
 * Explicit pills or leading mentions win so mid-sentence `@lead` references never wake a cooking lead.
 */
export function resolveRoomUserTargets(input: {
  readonly members: ReadonlyArray<RoomTargetResolutionMember>;
  readonly text: string;
  readonly explicitTargets?: ReadonlyArray<string> | undefined;
  readonly fallbackHandle?: string | null | undefined;
}): ResolvedRoomTargets {
  const parsed = parseRoomMentions(input.text);
  const memberByHandle = new Map(input.members.map((m) => [m.handle.toLowerCase(), m]));
  const targets = new Set<string>();
  const steer = new Set<string>();

  const addToken = (rawToken: string, isUrgent: boolean, allowLetCook: boolean) => {
    const token = rawToken.toLowerCase();
    if (token === "all" || token === "everyone") {
      for (const m of input.members) {
        if (m.letCook && m.role === "lead" && !isUrgent) continue;
        targets.add(m.handle);
        if (isUrgent) steer.add(m.handle);
      }
      return;
    }
    if (token === "bench") {
      for (const m of input.members) {
        if (m.role !== "lead") {
          targets.add(m.handle);
          if (isUrgent) steer.add(m.handle);
        }
      }
      return;
    }
    const direct = memberByHandle.get(token);
    if (direct !== undefined) {
      if (direct.letCook && !allowLetCook && !isUrgent) return;
      targets.add(direct.handle);
      if (isUrgent) steer.add(direct.handle);
      return;
    }
    // Group alias match (e.g., @neons, @reviewers)
    for (const m of input.members) {
      if (m.groups.some((g) => g.toLowerCase() === token)) {
        if (m.letCook && !allowLetCook && !isUrgent) continue;
        targets.add(m.handle);
        if (isUrgent) steer.add(m.handle);
      }
    }
  };

  const hasExplicit = (input.explicitTargets?.length ?? 0) > 0;
  if (hasExplicit) {
    for (const token of input.explicitTargets ?? []) {
      addToken(token, false, true);
    }
    // Urgent !@handle always honors explicit steer intent even alongside pills.
    for (const token of parsed.urgentSteerHandles) {
      addToken(token, true, true);
    }
  } else if (parsed.leadingHandles.length > 0 || parsed.mentionsAll) {
    if (parsed.mentionsAll) addToken("all", false, false);
    for (const token of parsed.leadingHandles) {
      addToken(token, parsed.urgentSteerHandles.includes(token), true);
    }
    for (const token of parsed.urgentSteerHandles) {
      addToken(token, true, true);
    }
  } else {
    for (const token of parsed.handles) {
      const isUrgent = parsed.urgentSteerHandles.includes(token);
      addToken(token, isUrgent, isUrgent);
    }
  }

  if (targets.size === 0 && input.fallbackHandle) {
    const fallback = memberByHandle.get(input.fallbackHandle.toLowerCase());
    if (fallback !== undefined) {
      targets.add(fallback.handle);
    }
  }

  const targetHandles = input.members.map((m) => m.handle).filter((handle) => targets.has(handle));
  const sleepingHandles = input.members
    .map((m) => m.handle)
    .filter((handle) => !targets.has(handle));

  return {
    targetHandles,
    steerHandles: [...steer].filter((h) => targets.has(h)),
    sleepingHandles,
  };
}

export function normalizeRoomHandle(raw: string, fallback = "agent"): RoomHandle {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 32);
  const candidate = cleaned.length > 0 ? cleaned : fallback;
  return candidate as RoomHandle;
}
