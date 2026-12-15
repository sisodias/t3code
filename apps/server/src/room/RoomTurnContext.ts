import {
  IsoDateTime,
  type ModelSelection,
  type RoomMember,
  type RoomMemberLiveView,
  type RoomVisibility,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import {
  buildLeadLiveShadowDigest,
  buildMemberWakePrompt,
  isRunLive,
  visibleDeltaEntriesForMember,
} from "./RoomDeltaBuilder.ts";
import type * as RoomStore from "./RoomStore.ts";

const PRIVATE_PREFIX_RE = /^\s*(?:\[private\]|\/private\b)\s*/i;

/** Injects live Room shadow + unseen Glass-Wall delta into native provider turns without altering visible bubbles. */
export const augmentNativeTurnWithRoomContext = Effect.fn(
  "RoomTurnContext.augmentNativeTurnWithRoomContext",
)(function* (input: {
  readonly roomStore: RoomStore.RoomStoreShape;
  readonly projectionStore: ProjectionStoreV2.ProjectionStoreV2Shape;
  readonly threadId: ThreadId;
  readonly userText: string;
  readonly createdBy: string;
}) {
  if (input.userText.includes("<t3_room_context ")) {
    return input.userText;
  }

  const found = yield* input.roomStore.findRoomByMemberThread(input.threadId);
  if (found === null) {
    return input.userText;
  }

  const { room, member } = found;
  const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));

  const isPrivate = PRIVATE_PREFIX_RE.test(input.userText);
  const visibility: RoomVisibility = isPrivate ? "private" : "room";
  const cleanedUserText = isPrivate
    ? input.userText.replace(PRIVATE_PREFIX_RE, "").trim() || input.userText
    : input.userText;

  const latestSeqBefore = yield* input.roomStore.getLatestSeq(room.id);
  const rawUnread = yield* input.roomStore.listEntries({
    roomId: room.id,
    afterSeq: member.lastSeenRoomSeq,
    limit: 80,
  });
  const unreadEntries = visibleDeltaEntriesForMember({
    entries: rawUnread,
    memberHandle: member.handle,
    afterSeq: member.lastSeenRoomSeq,
  });

  let latestSeqAfter = latestSeqBefore;
  if (input.createdBy === "user") {
    yield* input.roomStore.updateRoom({
      roomId: room.id,
      hopsUsedSinceHuman: 0,
      now,
    });
    const entry = yield* input.roomStore.appendEntry({
      roomId: room.id,
      kind: "user_message",
      fromHandle: "user",
      toHandles: [member.handle],
      wokenHandles: [member.handle],
      visibility,
      sourceThreadId: input.threadId,
      text: cleanedUserText,
      now,
    });
    latestSeqAfter = entry.seq;
  }

  yield* input.roomStore.advanceMemberCursor({
    roomId: room.id,
    memberId: member.id,
    seq: latestSeqAfter,
  });

  const isLead = member.id === room.leadMemberId;
  if (isLead && unreadEntries.length === 0 && room.whiteboard.trim().length === 0) {
    return input.userText;
  }

  const rawMembers = yield* input.roomStore.listMembers(room.id);
  let leadShadowDigest: string | null = null;
  const memberViews: RoomMemberLiveView[] = [];

  for (const candidate of rawMembers) {
    const built = yield* buildLiveView(
      input.projectionStore,
      room.leadMemberId,
      latestSeqAfter,
      candidate,
    );
    memberViews.push(built.view);
    if (!isLead && built.leadDigest !== null) {
      leadShadowDigest = built.leadDigest;
    }
  }

  return buildMemberWakePrompt({
    room,
    targetMember: member,
    members: memberViews,
    unreadEntries,
    leadShadowDigest,
    triggerSender: input.createdBy === "user" ? "user" : "system",
    triggerVisibility: visibility,
    triggerText: cleanedUserText,
    isFirstRoomTurn: member.lastSeenRoomSeq === 0,
  });
});

const buildLiveView = Effect.fn("RoomTurnContext.buildLiveView")(function* (
  projectionStore: ProjectionStoreV2.ProjectionStoreV2Shape,
  leadMemberId: string,
  latestSeq: number,
  member: RoomMember,
) {
  const isLead = member.id === leadMemberId;
  const records = yield* projectionStore
    .getThreadRecords(member.threadId, isLead ? ["runs", "turnItems"] : ["runs"])
    .pipe(Effect.orElseSucceed(() => null));

  let status: RoomMemberLiveView["status"] = "idle";
  let threadTitle = `@${member.handle}`;
  let modelSelection: ModelSelection | null = null;
  let worktreePath: string | null = null;
  let branch: string | null = null;
  let activeRunSummary: string | null = null;
  let leadDigest: string | null = null;

  if (records !== null) {
    threadTitle = records.thread.title;
    modelSelection = records.thread.modelSelection;
    worktreePath = records.thread.worktreePath;
    branch = records.thread.branch;
    const liveRun = [...records.runs].reverse().find(isRunLive);
    status = liveRun ? (isLead ? "cooking" : "working") : "idle";
    if (isLead) {
      const shadow = buildLeadLiveShadowDigest({
        leadMember: member,
        thread: records.thread,
        runs: records.runs,
        turnItems: records.turnItems,
      });
      leadDigest = shadow.digest;
      activeRunSummary = shadow.activeSummary;
    } else if (liveRun) {
      activeRunSummary = `Run #${liveRun.ordinal} (${liveRun.status})`;
    }
  }

  return {
    view: {
      ...member,
      threadTitle,
      modelSelection,
      worktreePath,
      branch,
      status,
      activeRunSummary,
      unreadCount: Math.max(0, latestSeq - member.lastSeenRoomSeq),
    },
    leadDigest,
  };
});
