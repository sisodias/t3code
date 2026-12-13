import {
  CommandId,
  IsoDateTime,
  MessageId,
  normalizeRoomHandle,
  resolveRoomUserTargets,
  type ModelSelection,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2TurnItem,
  type Room,
  type RoomAgentWakeMode,
  type RoomEntry,
  type RoomFeedLeadMode,
  type RoomHandle,
  type RoomId,
  type RoomMember,
  type RoomMemberActivityStatus,
  type RoomMemberLiveView,
  type RoomMemberRole,
  RoomServiceError,
  type RoomSnapshot,
  type RoomStreamEvent,
  type RoomVisibility,
  type RoomWriteAccess,
  type RoomsAddMemberInput,
  type RoomsApproveProposalInput,
  type RoomsArchiveInput,
  type RoomsFeedLeadInput,
  type RoomsFeedLeadResult,
  type RoomsForThreadInput,
  type RoomsForThreadResult,
  type RoomsGetInput,
  type RoomsListInput,
  type RoomsListResult,
  type RoomsPostMessageInput,
  type RoomsPostMessageResult,
  type RoomsPromoteThreadInput,
  type RoomsRemoveMemberInput,
  type RoomsStopInput,
  type RoomsStopResult,
  type RoomsSubscribeInput,
  type RoomsUpdateInput,
  type RoomsUpdateMemberInput,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import {
  buildLeadLiveShadowDigest,
  buildMemberWakePrompt,
  isRunLive,
  visibleDeltaEntriesForMember,
} from "./RoomDeltaBuilder.ts";
import * as RoomStore from "./RoomStore.ts";

interface PendingReplyMeta {
  readonly visibility: RoomVisibility;
  readonly fanoutClusterId: string | null;
  readonly replyToHandle: string;
}

export interface AgentRoomPostInput {
  readonly roomId: RoomId;
  readonly callerThreadId: ThreadId;
  readonly text: string;
  readonly toHandles?: ReadonlyArray<string> | undefined;
  readonly visibility?: RoomVisibility | undefined;
  readonly wakeMode?: RoomAgentWakeMode | undefined;
}

export interface AgentRoomPostResult {
  readonly entry: RoomEntry;
  readonly wokenHandles: ReadonlyArray<string>;
  readonly proposedHandles: ReadonlyArray<string>;
  readonly policyNote: string;
}

export interface AgentRoomFeedLeadInput {
  readonly roomId: RoomId;
  readonly callerThreadId: ThreadId;
  readonly summary: string;
  readonly mode: RoomFeedLeadMode;
  readonly pinToWhiteboard?: boolean | undefined;
}

export interface RoomServiceShape {
  readonly listRooms: (input: RoomsListInput) => Effect.Effect<RoomsListResult, RoomServiceError>;
  readonly getRoom: (input: RoomsGetInput) => Effect.Effect<RoomSnapshot, RoomServiceError>;
  readonly findForThread: (
    input: RoomsForThreadInput,
  ) => Effect.Effect<RoomsForThreadResult, RoomServiceError>;
  readonly subscribe: (
    input: RoomsSubscribeInput,
  ) => Stream.Stream<RoomStreamEvent, RoomServiceError>;
  readonly promoteThread: (
    input: RoomsPromoteThreadInput,
  ) => Effect.Effect<RoomSnapshot, RoomServiceError>;
  readonly addMember: (input: RoomsAddMemberInput) => Effect.Effect<RoomSnapshot, RoomServiceError>;
  readonly updateMember: (
    input: RoomsUpdateMemberInput,
  ) => Effect.Effect<RoomSnapshot, RoomServiceError>;
  readonly removeMember: (
    input: RoomsRemoveMemberInput,
  ) => Effect.Effect<RoomSnapshot, RoomServiceError>;
  readonly updateRoom: (input: RoomsUpdateInput) => Effect.Effect<RoomSnapshot, RoomServiceError>;
  readonly postUserMessage: (
    input: RoomsPostMessageInput,
  ) => Effect.Effect<RoomsPostMessageResult, RoomServiceError>;
  readonly feedLead: (
    input: RoomsFeedLeadInput,
  ) => Effect.Effect<RoomsFeedLeadResult, RoomServiceError>;
  readonly approveProposal: (
    input: RoomsApproveProposalInput,
  ) => Effect.Effect<RoomsPostMessageResult, RoomServiceError>;
  readonly stopRoom: (input: RoomsStopInput) => Effect.Effect<RoomsStopResult, RoomServiceError>;
  readonly archiveRoom: (input: RoomsArchiveInput) => Effect.Effect<RoomSnapshot, RoomServiceError>;
  /** Agent-callable post with server-enforced anti-spam policy + letCook protection. */
  readonly agentPost: (
    input: AgentRoomPostInput,
  ) => Effect.Effect<AgentRoomPostResult, RoomServiceError>;
  /** Agent-callable feed-lead respecting `@lead.letCook` (blocks unapproved steers). */
  readonly agentFeedLead: (
    input: AgentRoomFeedLeadInput,
  ) => Effect.Effect<RoomsFeedLeadResult, RoomServiceError>;
  /** Starts the background observer mirroring member run completions onto the Room Ledger. */
  readonly startObserver: () => Effect.Effect<void>;
}

export class RoomService extends Context.Service<RoomService, RoomServiceShape>()(
  "t3/room/RoomService",
) {}

const nowIso = Effect.map(DateTime.now, (dt) => DateTime.formatIso(dt) as IsoDateTime);

const defaultGroupsForMember = (
  role: RoomMemberRole,
  modelSelection: ModelSelection | null | undefined,
  explicit?: ReadonlyArray<RoomHandle> | undefined,
): RoomHandle[] => {
  const groups = new Set<RoomHandle>(explicit ?? []);
  if (role !== "lead") {
    groups.add("bench" as RoomHandle);
  }
  const model = modelSelection?.model?.toLowerCase() ?? "";
  if (model.includes("neon")) groups.add("neons" as RoomHandle);
  else if (model.includes("opus") || model.includes("claude")) groups.add("claudes" as RoomHandle);
  else if (model.includes("astra") || model.includes("gpt") || model.includes("codex")) {
    groups.add("codex" as RoomHandle);
  }
  if (role === "reviewer") groups.add("reviewers" as RoomHandle);
  if (role === "scout") groups.add("scouts" as RoomHandle);
  return [...groups];
};

const toOrchestrationError = (prefix: string, cause: unknown): RoomServiceError =>
  new RoomServiceError({
    code: "orchestration_error",
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer: Layer.Layer<
  RoomService,
  never,
  | RoomStore.RoomStore
  | ThreadManagement.ThreadManagementService
  | EventSink.EventSinkV2
  | ServerEnvironment.ServerEnvironmentIdentity
  | SecureRandom.SecureRandom
> = Layer.effect(
  RoomService,
  Effect.gen(function* () {
    const store = yield* RoomStore.RoomStore;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const eventSink = yield* EventSink.EventSinkV2;
    const envIdentity = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const random = yield* SecureRandom.SecureRandom;

    const updatesPubSub = yield* PubSub.unbounded<RoomId>();
    const pendingReplyMeta = new Map<ThreadId, PendingReplyMeta>();
    const lastNotifyByRoom = new Map<RoomId, number>();
    let observerFiber: Fiber.Fiber<void, unknown> | null = null;

    const nextId = (prefix: string) =>
      random.uuidV4().pipe(
        Effect.orDie,
        Effect.map((uuid) => `${prefix}_${uuid}`),
      );

    const publishUpdate = (roomId: RoomId) =>
      PubSub.publish(updatesPubSub, roomId).pipe(Effect.asVoid);

    const buildMemberLiveView = Effect.fn("RoomService.buildMemberLiveView")(function* (
      room: Room,
      member: RoomMember,
    ) {
      const records = yield* threads
        .getThreadRecords(member.threadId, ["runs", "turnItems"])
        .pipe(Effect.orElseSucceed(() => null));

      const unreadCount = yield* store.countUnreadForMember({
        roomId: room.id,
        memberHandle: member.handle,
        afterSeq: member.lastSeenRoomSeq,
      });

      if (records === null) {
        return {
          live: {
            ...member,
            threadTitle: `@${member.handle}`,
            modelSelection: null,
            status: "idle" as RoomMemberActivityStatus,
            activeRunSummary: null,
            unreadCount,
            worktreePath: null,
            branch: null,
          } satisfies RoomMemberLiveView,
          leadDigest: null as string | null,
        };
      }

      const sortedRuns = [...records.runs].toSorted((a, b) => a.ordinal - b.ordinal);
      const liveRun = [...sortedRuns].reverse().find(isRunLive);
      const latestRun = sortedRuns.at(-1);

      let status: RoomMemberActivityStatus = "idle";
      if (liveRun !== undefined) {
        status = member.role === "lead" ? "cooking" : "working";
      } else if (latestRun?.status === "failed") {
        status = "error";
      }

      let activeRunSummary: string | null = null;
      let leadDigest: string | null = null;
      if (member.id === room.leadMemberId) {
        const shadow = buildLeadLiveShadowDigest({
          leadMember: member,
          thread: records.thread,
          runs: records.runs,
          turnItems: records.turnItems,
        });
        leadDigest = shadow.digest;
        activeRunSummary = shadow.activeSummary;
      } else if (liveRun !== undefined) {
        activeRunSummary = `Working (run #${liveRun.ordinal})`;
      }

      return {
        live: {
          ...member,
          threadTitle: records.thread.title,
          modelSelection: records.thread.modelSelection,
          status,
          activeRunSummary,
          unreadCount,
          worktreePath: records.thread.worktreePath,
          branch: records.thread.branch,
        } satisfies RoomMemberLiveView,
        leadDigest,
      };
    });

    const buildSnapshot = Effect.fn("RoomService.buildSnapshot")(function* (
      roomId: RoomId,
      options?: { readonly afterSeq?: number | undefined; readonly limit?: number | undefined },
    ) {
      const room = yield* store.getRoom(roomId);
      if (room === null) {
        return yield* new RoomServiceError({
          code: "not_found",
          message: `Room ${roomId} not found.`,
        });
      }
      const rawMembers = yield* store.listMembers(roomId);
      const views: RoomMemberLiveView[] = [];
      let leadLiveDigest: string | null = null;
      for (const member of rawMembers) {
        const built = yield* buildMemberLiveView(room, member);
        views.push(built.live);
        if (built.leadDigest !== null) {
          leadLiveDigest = built.leadDigest;
        }
      }
      const entries = yield* store.listEntries({
        roomId,
        afterSeq: options?.afterSeq ?? 0,
        limit: options?.limit ?? 200,
      });
      const latestSeq = yield* store.getLatestSeq(roomId);
      return {
        room,
        members: views,
        entries: [...entries],
        latestSeq,
        leadLiveDigest,
      };
    });

    const buildSummary = Effect.fn("RoomService.buildSummary")(function* (room: Room) {
      const members = yield* store.listMembers(room.id);
      let workingCount = 0;
      let leadThreadId: ThreadId | null = null;
      for (const member of members) {
        if (member.id === room.leadMemberId) {
          leadThreadId = member.threadId;
        }
        const records = yield* threads
          .getThreadRecords(member.threadId, ["runs"])
          .pipe(Effect.orElseSucceed(() => null));
        if (records !== null && records.runs.some(isRunLive)) {
          workingCount += 1;
        }
      }
      const latestSeq = yield* store.getLatestSeq(room.id);
      return {
        room,
        memberCount: members.length,
        workingCount,
        latestSeq,
        leadThreadId,
        memberThreadIds: members.map((m) => m.threadId),
      };
    });

    const listRooms: RoomServiceShape["listRooms"] = Effect.fn("RoomService.listRooms")(
      function* (input) {
        const rooms = yield* store.listRooms({
          projectId: input.projectId,
          includeArchived: input.includeArchived,
        });
        const summaries = yield* Effect.forEach(rooms, buildSummary);
        return { rooms: summaries };
      },
    );

    const getRoom: RoomServiceShape["getRoom"] = (input) =>
      buildSnapshot(input.roomId, { afterSeq: input.afterSeq, limit: input.limit });

    const findForThread: RoomServiceShape["findForThread"] = Effect.fn("RoomService.findForThread")(
      function* (input) {
        const found = yield* store.findRoomByMemberThread(input.threadId);
        if (found === null) return { room: null };
        return { room: yield* buildSummary(found.room) };
      },
    );

    const createMemberThread = Effect.fn("RoomService.createMemberThread")(function* (input: {
      readonly room: Room;
      readonly leadThreadId: ThreadId;
      readonly handle: RoomHandle;
      readonly modelSelection: ModelSelection;
      readonly writeAccess: RoomWriteAccess;
    }) {
      const leadRecords = yield* threads
        .getThreadRecords(input.leadThreadId, [])
        .pipe(
          Effect.mapError((cause) => toOrchestrationError("Failed to read lead thread", cause)),
        );
      const leadThread = leadRecords.thread;
      const newThreadId = (yield* nextId("room_thread")) as ThreadId;
      const commandId = (yield* nextId("cmd")) as CommandId;

      // Inherit lead's runtimeMode so read-only MCP/search tools (t3_thread_read, t3_room_read,
      // grep) do not stall on hidden approval prompts; enforce read-only via plan mode + write guard.
      const runtimeMode = leadThread.runtimeMode;
      const interactionMode =
        input.writeAccess === "read_only" ? ("plan" as const) : leadThread.interactionMode;

      yield* threads
        .dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId,
          threadId: newThreadId,
          projectId: leadThread.projectId,
          title: `@${input.handle} · ${leadThread.title}`,
          titleRenamed: true,
          modelSelection: input.modelSelection,
          runtimeMode,
          interactionMode,
          branch: leadThread.branch,
          worktreePath: leadThread.worktreePath,
          ...(leadThread.toolOverrides === undefined
            ? {}
            : { toolOverrides: leadThread.toolOverrides }),
        })
        .pipe(
          Effect.mapError((cause) =>
            toOrchestrationError(`Failed to create thread for @${input.handle}`, cause),
          ),
        );

      return newThreadId;
    });

    const promoteThread: RoomServiceShape["promoteThread"] = Effect.fn("RoomService.promoteThread")(
      function* (input) {
        // Idempotent: if this thread already belongs to an active room, return that room.
        const existing = yield* store.findRoomByMemberThread(input.threadId);
        if (existing !== null) {
          return yield* buildSnapshot(existing.room.id);
        }

        const leadRecords = yield* threads
          .getThreadRecords(input.threadId, ["runs", "turnItems"])
          .pipe(
            Effect.mapError((cause) =>
              toOrchestrationError(`Thread ${input.threadId} could not be loaded`, cause),
            ),
          );
        const leadThread = leadRecords.thread;
        const environmentId = yield* envIdentity.getEnvironmentId;
        const now = yield* nowIso;
        const leadHandle = input.leadHandle ?? ("lead" as RoomHandle);
        const wakePolicy = input.wakePolicy ?? "bench_only";
        const hopBudget = input.hopBudgetPerHumanTurn ?? (wakePolicy === "human_only" ? 0 : 2);
        const roomTitle = input.title ?? `${leadThread.title} · Room`;

        const { room } = yield* store.createRoomWithLead({
          projectId: leadThread.projectId,
          title: roomTitle,
          whiteboard: input.whiteboard ?? "",
          rules:
            input.rules ??
            "Let @lead cook undisturbed unless explicitly steered. Advisors inspect read-only, flag gaps, and queue/pin findings.",
          wakePolicy,
          hopBudgetPerHumanTurn: hopBudget,
          leadMember: {
            handle: leadHandle,
            groups: defaultGroupsForMember("lead", leadThread.modelSelection),
            rolePrompt: "Primary implementation lead owning the main worktree.",
            environmentId,
            threadId: leadThread.id,
            writeAccess: "read_write",
            letCook: true,
          },
          now,
        });

        yield* store.appendEntry({
          roomId: room.id,
          kind: "system",
          fromHandle: "system",
          toHandles: [],
          wokenHandles: [],
          visibility: "room",
          text: `Room started with @${leadHandle} (${leadThread.title}) as lead [Let Cook ON].`,
          now,
        });

        const latestSeq = yield* store.getLatestSeq(room.id);
        const usedHandles = new Set<string>([leadHandle.toLowerCase()]);

        for (const spec of input.initialMembers ?? []) {
          let handle = normalizeRoomHandle(spec.handle);
          if (usedHandles.has(handle.toLowerCase())) {
            let suffix = 2;
            while (usedHandles.has(`${handle}-${suffix}`.toLowerCase())) suffix += 1;
            handle = normalizeRoomHandle(`${handle}-${suffix}`);
          }
          usedHandles.add(handle.toLowerCase());

          const role = spec.role ?? "advisor";
          const writeAccess = spec.writeAccess ?? "read_only";
          const threadId = yield* createMemberThread({
            room,
            leadThreadId: leadThread.id,
            handle,
            modelSelection: spec.modelSelection,
            writeAccess,
          });
          yield* store.addMember({
            roomId: room.id,
            handle,
            groups: defaultGroupsForMember(role, spec.modelSelection, spec.groups),
            role,
            rolePrompt: spec.rolePrompt ?? "",
            environmentId,
            threadId,
            writeAccess,
            letCook: spec.letCook ?? false,
            lastSeenRoomSeq: latestSeq,
            now,
          });
        }

        yield* publishUpdate(room.id);
        return yield* buildSnapshot(room.id);
      },
    );

    const addMember: RoomServiceShape["addMember"] = Effect.fn("RoomService.addMember")(
      function* (input) {
        const room = yield* store.getRoom(input.roomId);
        if (room === null) {
          return yield* new RoomServiceError({
            code: "not_found",
            message: `Room ${input.roomId} not found.`,
          });
        }
        const members = yield* store.listMembers(room.id);
        const lead = members.find((m) => m.id === room.leadMemberId);
        if (lead === undefined) {
          return yield* new RoomServiceError({
            code: "invalid_input",
            message: `Room ${room.id} is missing its lead member.`,
          });
        }

        const usedHandles = new Set(members.map((m) => m.handle.toLowerCase()));
        let handle = normalizeRoomHandle(input.handle);
        if (usedHandles.has(handle.toLowerCase())) {
          let suffix = 2;
          while (usedHandles.has(`${handle}-${suffix}`.toLowerCase())) suffix += 1;
          handle = normalizeRoomHandle(`${handle}-${suffix}`);
        }

        const role = input.role ?? "advisor";
        const writeAccess = input.writeAccess ?? "read_only";
        const environmentId = yield* envIdentity.getEnvironmentId;
        const now = yield* nowIso;

        let threadId: ThreadId;
        let resolvedModelSelection: ModelSelection | null = input.modelSelection ?? null;
        if (input.threadId !== undefined) {
          const existingThread = yield* threads
            .getThreadRecords(input.threadId, [])
            .pipe(
              Effect.mapError((cause) =>
                toOrchestrationError(`Thread ${input.threadId} not found`, cause),
              ),
            );
          threadId = existingThread.thread.id;
          resolvedModelSelection = existingThread.thread.modelSelection;
        } else {
          if (input.modelSelection === undefined) {
            return yield* new RoomServiceError({
              code: "invalid_input",
              message: "Either modelSelection or an existing threadId is required to add a member.",
            });
          }
          threadId = yield* createMemberThread({
            room,
            leadThreadId: lead.threadId,
            handle,
            modelSelection: input.modelSelection,
            writeAccess,
          });
        }

        const latestSeq = yield* store.getLatestSeq(room.id);
        yield* store.addMember({
          roomId: room.id,
          handle,
          groups: defaultGroupsForMember(role, resolvedModelSelection, input.groups),
          role,
          rolePrompt: input.rolePrompt ?? "",
          environmentId,
          threadId,
          writeAccess,
          letCook: input.letCook ?? false,
          lastSeenRoomSeq: latestSeq,
          now,
        });

        yield* store.appendEntry({
          roomId: room.id,
          kind: "system",
          fromHandle: "system",
          toHandles: [handle],
          wokenHandles: [],
          visibility: "room",
          text: `@${handle} joined as ${role} (${writeAccess === "read_only" ? "read-only" : "read-write"}).`,
          now,
        });

        yield* publishUpdate(room.id);
        return yield* buildSnapshot(room.id);
      },
    );

    const updateMember: RoomServiceShape["updateMember"] = Effect.fn("RoomService.updateMember")(
      function* (input) {
        const now = yield* nowIso;
        yield* store.updateMember({
          roomId: input.roomId,
          memberId: input.memberId,
          handle: input.handle,
          role: input.role,
          groups: input.groups,
          rolePrompt: input.rolePrompt,
          writeAccess: input.writeAccess,
          letCook: input.letCook,
          now,
        });
        yield* publishUpdate(input.roomId);
        return yield* buildSnapshot(input.roomId);
      },
    );

    const removeMember: RoomServiceShape["removeMember"] = Effect.fn("RoomService.removeMember")(
      function* (input) {
        const now = yield* nowIso;
        yield* store.removeMember({
          roomId: input.roomId,
          memberId: input.memberId,
          now,
        });
        yield* publishUpdate(input.roomId);
        return yield* buildSnapshot(input.roomId);
      },
    );

    const updateRoom: RoomServiceShape["updateRoom"] = Effect.fn("RoomService.updateRoom")(
      function* (input) {
        const now = yield* nowIso;
        const previous = yield* store.getRoom(input.roomId);
        if (previous === null) {
          return yield* new RoomServiceError({
            code: "not_found",
            message: `Room ${input.roomId} not found.`,
          });
        }
        const nextHopBudget =
          input.hopBudgetPerHumanTurn ??
          (input.wakePolicy !== undefined && input.wakePolicy !== previous.wakePolicy
            ? input.wakePolicy === "human_only"
              ? 0
              : Math.max(previous.hopBudgetPerHumanTurn, 2)
            : undefined);

        yield* store.updateRoom({
          roomId: input.roomId,
          title: input.title,
          whiteboard: input.whiteboard,
          rules: input.rules,
          wakePolicy: input.wakePolicy,
          hopBudgetPerHumanTurn: nextHopBudget,
          now,
        });

        if (input.whiteboard !== undefined && input.whiteboard !== previous.whiteboard) {
          yield* store.appendEntry({
            roomId: input.roomId,
            kind: "whiteboard_update",
            fromHandle: "user",
            toHandles: [],
            wokenHandles: [],
            visibility: "room",
            text:
              input.whiteboard.trim().length > 0
                ? `Updated Pinned Whiteboard:\n${input.whiteboard.trim().slice(0, 600)}`
                : "Cleared Pinned Whiteboard.",
            now,
          });
        }

        yield* publishUpdate(input.roomId);
        return yield* buildSnapshot(input.roomId);
      },
    );

    /** Dispatches a single member wake with its personal cursor delta + live lead shadow digest. */
    const wakeMembers = Effect.fn("RoomService.wakeMembers")(function* (input: {
      readonly room: Room;
      readonly snapshotBeforeWake: RoomSnapshot;
      readonly entry: RoomEntry;
      readonly targets: ReadonlyArray<RoomMember>;
      readonly triggerSender: string;
      readonly triggerVisibility: RoomVisibility;
      readonly triggerText: string;
      readonly sendModeForMember: (member: RoomMember) => "auto" | "queue" | "steer";
      readonly createdBy: "user" | "agent";
      readonly creationSource: "web" | "mcp";
    }) {
      const wokenHandles: string[] = [];
      const skippedBusyHandles: string[] = [];
      const allEntries = yield* store.listEntries({
        roomId: input.room.id,
        afterSeq: 0,
        limit: 500,
      });

      for (const member of input.targets) {
        const unread = visibleDeltaEntriesForMember({
          entries: allEntries,
          memberHandle: member.handle,
          afterSeq: member.lastSeenRoomSeq,
          excludeEntryId: input.entry.id,
        });

        const prompt = buildMemberWakePrompt({
          room: input.room,
          targetMember: member,
          members: input.snapshotBeforeWake.members,
          unreadEntries: unread,
          leadShadowDigest: input.snapshotBeforeWake.leadLiveDigest,
          triggerSender: input.triggerSender,
          triggerVisibility: input.triggerVisibility,
          triggerText: input.triggerText,
          isFirstRoomTurn: member.lastSeenRoomSeq === 0,
        });

        const commandId = (yield* nextId("cmd")) as CommandId;
        const messageId = (yield* nextId("msg")) as MessageId;
        const mode = input.sendModeForMember(member);

        pendingReplyMeta.set(member.threadId, {
          visibility: input.triggerVisibility,
          fanoutClusterId: input.entry.fanoutClusterId,
          replyToHandle: input.triggerSender,
        });

        yield* store.advanceMemberCursor({
          roomId: input.room.id,
          memberId: member.id,
          seq: input.entry.seq,
        });

        yield* threads
          .sendToThread({
            projectId: input.room.projectId,
            commandId,
            threadId: member.threadId,
            messageId,
            text: prompt,
            attachments: [],
            mode,
            createdBy: input.createdBy,
            creationSource: input.creationSource,
          })
          .pipe(
            Effect.tap(() => Effect.sync(() => wokenHandles.push(member.handle))),
            Effect.catch(() => Effect.sync(() => skippedBusyHandles.push(member.handle))),
          );
      }

      return { wokenHandles, skippedBusyHandles };
    });

    const postUserMessage: RoomServiceShape["postUserMessage"] = Effect.fn(
      "RoomService.postUserMessage",
    )(function* (input) {
      const snapshotBefore = yield* buildSnapshot(input.roomId);
      const room = snapshotBefore.room;
      const members = yield* store.listMembers(room.id);
      const now = yield* nowIso;

      // Every human message resets the anti-spam hop budget.
      yield* store.updateRoom({
        roomId: room.id,
        hopsUsedSinceHuman: 0,
        now,
      });

      const resolved = resolveRoomUserTargets({
        members: snapshotBefore.members,
        text: input.text,
        explicitTargets: input.toHandles,
      });

      const targetMembers = members.filter((m) => resolved.targetHandles.includes(m.handle));
      const visibility: RoomVisibility = input.visibility ?? "room";
      const fanoutClusterId = targetMembers.length >= 2 ? yield* nextId("fanout") : null;

      const entry = yield* store.appendEntry({
        roomId: room.id,
        kind: "user_message",
        fromHandle: "user",
        toHandles: targetMembers.map((m) => m.handle),
        wokenHandles: targetMembers.map((m) => m.handle),
        visibility,
        fanoutClusterId,
        text: input.text,
        now,
      });

      const deliveryGear = input.deliveryGear ?? "normal";
      const { wokenHandles, skippedBusyHandles } = yield* wakeMembers({
        room: { ...room, hopsUsedSinceHuman: 0 },
        snapshotBeforeWake: snapshotBefore,
        entry,
        targets: targetMembers,
        triggerSender: "user",
        triggerVisibility: visibility,
        triggerText: input.text,
        sendModeForMember: (member) => {
          if (resolved.steerHandles.includes(member.handle) || deliveryGear === "steer") {
            return "steer";
          }
          if (deliveryGear === "queue_digest") {
            return "queue";
          }
          // If targeting @lead while letCook is on, queue cleanly instead of steering mid-turn.
          if (member.letCook) {
            return "queue";
          }
          return "auto";
        },
        createdBy: "user",
        creationSource: "web",
      });

      yield* publishUpdate(room.id);
      const snapshot = yield* buildSnapshot(room.id);
      return { entry, wokenHandles, skippedBusyHandles, snapshot };
    });

    const feedLead: RoomServiceShape["feedLead"] = Effect.fn("RoomService.feedLead")(
      function* (input) {
        const snapshotBefore = yield* buildSnapshot(input.roomId);
        const room = snapshotBefore.room;
        const members = yield* store.listMembers(room.id);
        const lead = members.find((m) => m.id === room.leadMemberId);
        if (lead === undefined) {
          return yield* new RoomServiceError({
            code: "not_found",
            message: `Room ${room.id} has no lead member.`,
          });
        }
        const now = yield* nowIso;

        if (input.pinToWhiteboard === true || input.mode === "passive_pin") {
          const nextBoard = room.whiteboard.trim()
            ? `${room.whiteboard.trim()}\n\n---\n${input.summary.trim()}`
            : input.summary.trim();
          yield* store.updateRoom({
            roomId: room.id,
            whiteboard: nextBoard.slice(-7_800),
            now,
          });
        }

        const wakesLead = input.mode === "queue_on_finish" || input.mode === "steer";
        const entry = yield* store.appendEntry({
          roomId: room.id,
          kind: "user_message",
          fromHandle: "user",
          toHandles: [lead.handle],
          wokenHandles: wakesLead ? [lead.handle] : [],
          visibility: "room",
          text: `[Feed → @${lead.handle} (${input.mode})]\n${input.summary}`,
          now,
        });

        if (wakesLead) {
          yield* wakeMembers({
            room,
            snapshotBeforeWake: snapshotBefore,
            entry,
            targets: [lead],
            triggerSender: "user",
            triggerVisibility: "room",
            triggerText: `Room findings to absorb:\n${input.summary}`,
            sendModeForMember: () => (input.mode === "steer" ? "steer" : "queue"),
            createdBy: "user",
            creationSource: "web",
          });
        }

        yield* publishUpdate(room.id);
        const snapshot = yield* buildSnapshot(room.id);
        return { entry, appliedMode: input.mode, snapshot };
      },
    );

    const agentPost: RoomServiceShape["agentPost"] = Effect.fn("RoomService.agentPost")(
      function* (input) {
        const snapshotBefore = yield* buildSnapshot(input.roomId);
        const room = snapshotBefore.room;
        const members = yield* store.listMembers(room.id);
        const caller = members.find((m) => m.threadId === input.callerThreadId);
        if (caller === undefined) {
          return yield* new RoomServiceError({
            code: "not_found",
            message: `Calling thread ${input.callerThreadId} is not a member of room ${room.id}.`,
          });
        }

        const now = yield* nowIso;
        const wakeMode: RoomAgentWakeMode = input.wakeMode ?? "none";
        const visibility: RoomVisibility = input.visibility ?? "room";

        const resolved = resolveRoomUserTargets({
          members: snapshotBefore.members.filter((m) => m.id !== caller.id),
          text: input.text,
          explicitTargets: input.toHandles,
        });
        const candidateMembers = members.filter(
          (m) => m.id !== caller.id && resolved.targetHandles.includes(m.handle),
        );

        const allowedToWake: RoomMember[] = [];
        const proposedOnly: RoomMember[] = [];
        let policyNote = "Posted passively to Room Ledger (woke nobody).";

        if (wakeMode === "propose" && candidateMembers.length > 0) {
          proposedOnly.push(...candidateMembers);
          policyNote = `Proposed waking ${proposedOnly.map((m) => `@${m.handle}`).join(", ")}; awaiting user approval.`;
        } else if (wakeMode === "respect_policy" && candidateMembers.length > 0) {
          let remainingBudget = Math.max(0, room.hopBudgetPerHumanTurn - room.hopsUsedSinceHuman);
          for (const candidate of candidateMembers) {
            // Server-enforced physics: never wake a letCook member, never wake anyone in human_only,
            // never wake lead in bench_only, and never exceed hopBudget.
            const blockedByPolicy =
              room.wakePolicy === "human_only" ||
              candidate.letCook ||
              (room.wakePolicy === "bench_only" && candidate.role === "lead") ||
              remainingBudget <= 0;

            if (blockedByPolicy) {
              proposedOnly.push(candidate);
            } else {
              allowedToWake.push(candidate);
              remainingBudget -= 1;
            }
          }
          if (allowedToWake.length > 0 && proposedOnly.length > 0) {
            policyNote = `Woke ${allowedToWake.map((m) => `@${m.handle}`).join(", ")}; held ${proposedOnly.map((m) => `@${m.handle}`).join(", ")} for user approval (letCook/policy/hop budget).`;
          } else if (allowedToWake.length > 0) {
            policyNote = `Woke ${allowedToWake.map((m) => `@${m.handle}`).join(", ")} under ${room.wakePolicy} policy.`;
          } else if (proposedOnly.length > 0) {
            policyNote = `Wake held for user approval (${room.wakePolicy} / letCook / hop budget): ${proposedOnly.map((m) => `@${m.handle}`).join(", ")}.`;
          }
        }

        const kind =
          proposedOnly.length > 0 && allowedToWake.length === 0
            ? "handoff_proposal"
            : "agent_reply";
        const entry = yield* store.appendEntry({
          roomId: room.id,
          kind,
          fromHandle: caller.handle,
          toHandles: candidateMembers.map((m) => m.handle),
          wokenHandles: allowedToWake.map((m) => m.handle),
          proposedWakeHandles: proposedOnly.map((m) => m.handle),
          visibility,
          sourceThreadId: caller.threadId,
          text: input.text,
          now,
        });

        yield* store.advanceMemberCursor({
          roomId: room.id,
          memberId: caller.id,
          seq: entry.seq,
        });

        let wokenHandles: string[] = [];
        if (allowedToWake.length > 0) {
          const updatedRoom = yield* store.incrementHopsUsed({
            roomId: room.id,
            delta: allowedToWake.length,
            now,
          });
          const woke = yield* wakeMembers({
            room: updatedRoom,
            snapshotBeforeWake: snapshotBefore,
            entry,
            targets: allowedToWake,
            triggerSender: `@${caller.handle}`,
            triggerVisibility: visibility,
            triggerText: input.text,
            sendModeForMember: () => "auto",
            createdBy: "agent",
            creationSource: "mcp",
          });
          wokenHandles = woke.wokenHandles;
        }

        yield* publishUpdate(room.id);
        return {
          entry,
          wokenHandles,
          proposedHandles: proposedOnly.map((m) => m.handle),
          policyNote,
        };
      },
    );

    const agentFeedLead: RoomServiceShape["agentFeedLead"] = Effect.fn("RoomService.agentFeedLead")(
      function* (input) {
        const snapshotBefore = yield* buildSnapshot(input.roomId);
        const room = snapshotBefore.room;
        const members = yield* store.listMembers(room.id);
        const caller = members.find((m) => m.threadId === input.callerThreadId);
        const lead = members.find((m) => m.id === room.leadMemberId);
        if (caller === undefined || lead === undefined) {
          return yield* new RoomServiceError({
            code: "not_found",
            message: "Caller or lead member not found in room.",
          });
        }

        const now = yield* nowIso;
        // Agents can NEVER mid-turn steer a lead whose letCook lock is enabled.
        const effectiveMode: RoomFeedLeadMode =
          input.mode === "steer" && lead.letCook ? "queue_on_finish" : input.mode;

        if (input.pinToWhiteboard === true || effectiveMode === "passive_pin") {
          const nextBoard = room.whiteboard.trim()
            ? `${room.whiteboard.trim()}\n\n---\n[From @${caller.handle}] ${input.summary.trim()}`
            : `[From @${caller.handle}] ${input.summary.trim()}`;
          yield* store.updateRoom({
            roomId: room.id,
            whiteboard: nextBoard.slice(-7_800),
            now,
          });
        }

        // In human_only mode or when lead has letCook ON, agent queue/steer becomes a 1-click proposal
        // unless passive_pin was chosen.
        const requiresUserApproval =
          effectiveMode !== "passive_pin" && (room.wakePolicy === "human_only" || lead.letCook);

        const entry = yield* store.appendEntry({
          roomId: room.id,
          kind: requiresUserApproval ? "handoff_proposal" : "agent_reply",
          fromHandle: caller.handle,
          toHandles: [lead.handle],
          wokenHandles:
            !requiresUserApproval && effectiveMode !== "passive_pin" ? [lead.handle] : [],
          proposedWakeHandles: requiresUserApproval ? [lead.handle] : [],
          visibility: "room",
          sourceThreadId: caller.threadId,
          text: `[Feed → @${lead.handle} (${effectiveMode})]\n${input.summary}`,
          now,
        });

        if (!requiresUserApproval && effectiveMode !== "passive_pin") {
          yield* wakeMembers({
            room,
            snapshotBeforeWake: snapshotBefore,
            entry,
            targets: [lead],
            triggerSender: `@${caller.handle}`,
            triggerVisibility: "room",
            triggerText: `Findings from @${caller.handle}:\n${input.summary}`,
            sendModeForMember: () => (effectiveMode === "steer" ? "steer" : "queue"),
            createdBy: "agent",
            creationSource: "mcp",
          });
        }

        yield* publishUpdate(room.id);
        const snapshot = yield* buildSnapshot(room.id);
        return { entry, appliedMode: effectiveMode, snapshot };
      },
    );

    const approveProposal: RoomServiceShape["approveProposal"] = Effect.fn(
      "RoomService.approveProposal",
    )(function* (input) {
      const snapshotBefore = yield* buildSnapshot(input.roomId);
      const room = snapshotBefore.room;
      const entry = yield* store.getEntry(room.id, input.entryId);
      if (entry === null) {
        return yield* new RoomServiceError({
          code: "not_found",
          message: `Proposal entry ${input.entryId} not found.`,
        });
      }
      if (entry.proposedWakeHandles.length === 0) {
        return yield* new RoomServiceError({
          code: "invalid_input",
          message: `Entry ${input.entryId} has no pending wake proposal.`,
        });
      }
      const members = yield* store.listMembers(room.id);
      const targetMembers = members.filter((m) => entry.proposedWakeHandles.includes(m.handle));
      const now = yield* nowIso;

      // Approving a proposal counts as human action → resets hop counter.
      yield* store.updateRoom({ roomId: room.id, hopsUsedSinceHuman: 0, now });
      const { wokenHandles, skippedBusyHandles } = yield* wakeMembers({
        room: { ...room, hopsUsedSinceHuman: 0 },
        snapshotBeforeWake: snapshotBefore,
        entry,
        targets: targetMembers,
        triggerSender: `@${entry.fromHandle} (approved by user)`,
        triggerVisibility: entry.visibility,
        triggerText: entry.text,
        sendModeForMember: (member) => (member.letCook ? "queue" : "auto"),
        createdBy: "user",
        creationSource: "web",
      });

      const updatedEntry = yield* store.markProposalApproved({
        roomId: room.id,
        entryId: entry.id,
        wokenHandles,
        now,
      });

      yield* publishUpdate(room.id);
      const snapshot = yield* buildSnapshot(room.id);
      return { entry: updatedEntry, wokenHandles, skippedBusyHandles, snapshot };
    });

    const stopRoom: RoomServiceShape["stopRoom"] = Effect.fn("RoomService.stopRoom")(
      function* (input) {
        const room = yield* store.getRoom(input.roomId);
        if (room === null) {
          return yield* new RoomServiceError({
            code: "not_found",
            message: `Room ${input.roomId} not found.`,
          });
        }
        const members = yield* store.listMembers(room.id);
        const interruptedHandles: string[] = [];
        for (const member of members) {
          const commandId = (yield* nextId("cmd")) as CommandId;
          yield* threads
            .interruptThread({
              projectId: room.projectId,
              threadId: member.threadId,
              commandId,
              reason: "Room stopped by user.",
            })
            .pipe(
              Effect.tap(() => Effect.sync(() => interruptedHandles.push(member.handle))),
              Effect.catch(() => Effect.void),
            );
        }
        const now = yield* nowIso;
        if (interruptedHandles.length > 0) {
          yield* store.appendEntry({
            roomId: room.id,
            kind: "system",
            fromHandle: "system",
            toHandles: [],
            wokenHandles: [],
            visibility: "room",
            text: `Stopped room activity (${interruptedHandles.map((h) => `@${h}`).join(", ")}).`,
            now,
          });
        }
        yield* publishUpdate(room.id);
        const snapshot = yield* buildSnapshot(room.id);
        return { interruptedHandles, snapshot };
      },
    );

    const archiveRoom: RoomServiceShape["archiveRoom"] = Effect.fn("RoomService.archiveRoom")(
      function* (input) {
        const now = yield* nowIso;
        yield* store.updateRoom({
          roomId: input.roomId,
          archivedAt: input.archived ? now : null,
          now,
        });
        yield* publishUpdate(input.roomId);
        return yield* buildSnapshot(input.roomId);
      },
    );

    const handleOrchestrationEvent = Effect.fn("RoomService.handleOrchestrationEvent")(function* (
      stored: OrchestrationV2StoredEvent,
    ) {
      const event = stored.event;
      if (
        event.type !== "run.updated" &&
        event.type !== "run.created" &&
        event.type !== "turn-item.updated"
      ) {
        return;
      }

      const found = yield* store
        .findRoomByMemberThread(event.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (found === null) return;
      const { room, member } = found;

      if (
        event.type === "run.updated" &&
        (event.payload.status === "completed" ||
          event.payload.status === "failed" ||
          event.payload.status === "interrupted")
      ) {
        const runId = event.payload.id;
        const alreadyRecorded = yield* store
          .hasEntryForSourceRun({ roomId: room.id, threadId: member.threadId, runId })
          .pipe(Effect.orElseSucceed(() => true));
        if (alreadyRecorded) {
          yield* publishUpdate(room.id);
          return;
        }

        const records = yield* threads
          .getThreadRecords(member.threadId, ["turnItems"])
          .pipe(Effect.orElseSucceed(() => null));
        if (records === null) return;

        const runItems = records.turnItems.filter((item) => item.runId === runId);
        const assistantTexts = runItems
          .filter(
            (item): item is Extract<OrchestrationV2TurnItem, { type: "assistant_message" }> =>
              item.type === "assistant_message" && item.text.trim().length > 0,
          )
          .map((item) => item.text.trim());
        const editedFiles = Array.from(
          new Set(
            runItems.flatMap((item) =>
              item.type === "file_change"
                ? item.changes?.length
                  ? item.changes.map((c) => c.path)
                  : [item.fileName]
                : [],
            ),
          ),
        );

        let summaryText = assistantTexts.join("\n\n");
        if (summaryText.length === 0) {
          if (event.payload.status === "failed") {
            const firstError = runItems.find(
              (item): item is Extract<OrchestrationV2TurnItem, { type: "error" }> =>
                item.type === "error",
            );
            summaryText = `Turn failed${firstError ? `: ${firstError.failure.message}` : "."}`;
          } else if (event.payload.status === "interrupted") {
            summaryText = "Turn interrupted.";
          } else if (editedFiles.length > 0) {
            summaryText = `Completed edits to ${editedFiles.join(", ")}.`;
          } else {
            yield* publishUpdate(room.id);
            return;
          }
        } else if (member.role === "lead" && editedFiles.length > 0) {
          summaryText = `${summaryText}\n\n_Files touched: ${editedFiles.slice(0, 12).join(", ")}${editedFiles.length > 12 ? ` (+${editedFiles.length - 12} more)` : ""}_`;
        }

        const replyMeta = pendingReplyMeta.get(member.threadId);
        pendingReplyMeta.delete(member.threadId);
        const now = yield* nowIso;

        const entry = yield* store
          .appendEntry({
            roomId: room.id,
            kind: member.role === "lead" ? "lead_milestone" : "agent_reply",
            fromHandle: member.handle,
            toHandles: replyMeta ? [replyMeta.replyToHandle] : [],
            wokenHandles: [],
            visibility: replyMeta?.visibility ?? "room",
            fanoutClusterId: replyMeta?.fanoutClusterId ?? null,
            sourceThreadId: member.threadId,
            sourceRunId: runId,
            text: summaryText,
            now,
          })
          .pipe(Effect.orElseSucceed(() => null));

        if (entry !== null) {
          yield* store
            .advanceMemberCursor({
              roomId: room.id,
              memberId: member.id,
              seq: entry.seq,
            })
            .pipe(Effect.ignore);
        }

        yield* publishUpdate(room.id);
        return;
      }

      // Throttled live update for in-flight cooking status and shadow feed.
      const nowMs = yield* Clock.currentTimeMillis;
      const lastMs = lastNotifyByRoom.get(room.id) ?? 0;
      if (nowMs - lastMs >= 600) {
        lastNotifyByRoom.set(room.id, nowMs);
        yield* publishUpdate(room.id);
      }
    });

    const startObserver: RoomServiceShape["startObserver"] = Effect.fn("RoomService.startObserver")(
      function* () {
        if (observerFiber !== null) return;
        observerFiber = yield* eventSink.stream().pipe(
          Stream.runForEach((event) => handleOrchestrationEvent(event)),
          Effect.ignore,
          Effect.forkDetach,
        );
      },
    );

    const resolveTargetRoomId = Effect.fn("RoomService.resolveTargetRoomId")(function* (
      input: RoomsSubscribeInput,
    ) {
      if (input.roomId !== undefined) return input.roomId;
      if (input.threadId !== undefined) {
        const found = yield* store.findRoomByMemberThread(input.threadId);
        return found?.room.id ?? null;
      }
      return null;
    });

    const subscribe: RoomServiceShape["subscribe"] = (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const initialList = yield* listRooms({});
          const targetRoomId = yield* resolveTargetRoomId(input);
          const initialDetail =
            targetRoomId === null
              ? null
              : yield* buildSnapshot(targetRoomId).pipe(Effect.orElseSucceed(() => null));

          const initialEvent: RoomStreamEvent = {
            type: "snapshot",
            rooms: [...initialList.rooms],
            detail: initialDetail,
          };

          const liveStream = Stream.fromPubSub(updatesPubSub).pipe(
            Stream.mapEffect((updatedRoomId) =>
              Effect.gen(function* () {
                const currentList = yield* listRooms({});
                const resolvedId = yield* resolveTargetRoomId(input);
                const detail =
                  resolvedId === null
                    ? null
                    : yield* buildSnapshot(resolvedId).pipe(Effect.orElseSucceed(() => null));
                return {
                  type: "room_updated" as const,
                  roomId: updatedRoomId,
                  rooms: [...currentList.rooms],
                  detail,
                } satisfies RoomStreamEvent;
              }),
            ),
          );

          return Stream.concat(Stream.make(initialEvent), liveStream);
        }),
      );

    return RoomService.of({
      listRooms,
      getRoom,
      findForThread,
      subscribe,
      promoteThread,
      addMember,
      updateMember,
      removeMember,
      updateRoom,
      postUserMessage,
      feedLead,
      approveProposal,
      stopRoom,
      archiveRoom,
      agentPost,
      agentFeedLead,
      startObserver,
    });
  }),
);
