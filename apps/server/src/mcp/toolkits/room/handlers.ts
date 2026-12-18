import {
  type ModelSelection,
  normalizeRoomHandle,
  OrchestratorMcpFailure,
  type RoomHandle,
  type RoomId,
  type RoomServiceError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as RoomService from "../../../room/RoomService.ts";
import * as RoomStore from "../../../room/RoomStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { RoomToolkit } from "./tools.ts";

const toMcpFailure = (error: RoomServiceError): OrchestratorMcpFailure =>
  new OrchestratorMcpFailure({
    code:
      error.code === "invalid_input" || error.code === "policy_blocked"
        ? "invalid_request"
        : "orchestration_error",
    message: error.message,
  });

const unavailableRooms = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "T3 Rooms service is not mounted in this server runtime.",
  });

const resolveCallerRoom = Effect.fn("mcp.room.resolveCallerRoom")(function* (operation: string) {
  const storeOpt = yield* Effect.serviceOption(RoomStore.RoomStore);
  const roomsOpt = yield* Effect.serviceOption(RoomService.RoomService);
  if (Option.isNone(storeOpt) || Option.isNone(roomsOpt)) {
    return yield* unavailableRooms();
  }
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const threadScope = yield* McpInvocationContext.requireThreadScope(scope, operation);
  const found = yield* storeOpt.value
    .findRoomByMemberThread(threadScope.thread.threadId)
    .pipe(Effect.mapError(toMcpFailure));
  if (found === null) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `${operation} is only available to threads inside an active T3 Room. Call t3_room_manage first to create or join a room.`,
    });
  }
  return {
    scope: threadScope,
    room: found.room,
    member: found.member,
    rooms: roomsOpt.value,
  };
});

const handlers = {
  t3_room_manage: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const storeOpt = yield* Effect.serviceOption(RoomStore.RoomStore);
      const roomsOpt = yield* Effect.serviceOption(RoomService.RoomService);
      if (Option.isNone(storeOpt) || Option.isNone(roomsOpt)) {
        return yield* unavailableRooms();
      }
      const store = storeOpt.value;
      const rooms = roomsOpt.value;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadScope = yield* McpInvocationContext.requireThreadScope(scope, "t3_room_manage");
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const callerThreadId = threadScope.thread.threadId;

      const callerFound = yield* store
        .findRoomByMemberThread(callerThreadId)
        .pipe(Effect.mapError(toMcpFailure));

      let roomId: RoomId;
      if (callerFound !== null) {
        roomId = callerFound.room.id;
      } else {
        const targetLeadThreadId = input.leadThreadId ?? callerThreadId;
        const promoted = yield* rooms
          .promoteThread({
            threadId: targetLeadThreadId,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.whiteboard === undefined ? {} : { whiteboard: input.whiteboard }),
            ...(input.rules === undefined ? {} : { rules: input.rules }),
            wakePolicy: input.wakePolicy ?? "bench_only",
            ...(input.hopBudgetPerHumanTurn === undefined
              ? {}
              : { hopBudgetPerHumanTurn: input.hopBudgetPerHumanTurn }),
          })
          .pipe(Effect.mapError(toMcpFailure));
        roomId = promoted.room.id;

        // If the agent attached a *different* lead thread (e.g. watching HALO main from a side thread),
        // also register the calling thread as an advisor in that room so it immediately gets room tools.
        if (
          targetLeadThreadId !== callerThreadId &&
          !promoted.members.some((m) => m.threadId === callerThreadId)
        ) {
          yield* rooms
            .addMember({
              roomId,
              handle: normalizeRoomHandle("advisor-1"),
              threadId: callerThreadId,
              role: "advisor",
              writeAccess: "read_only",
              letCook: false,
            })
            .pipe(Effect.mapError(toMcpFailure));
        }
      }

      if (
        callerFound !== null &&
        (input.title !== undefined ||
          input.whiteboard !== undefined ||
          input.rules !== undefined ||
          input.wakePolicy !== undefined ||
          input.hopBudgetPerHumanTurn !== undefined)
      ) {
        yield* rooms
          .updateRoom({
            roomId,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.whiteboard === undefined ? {} : { whiteboard: input.whiteboard }),
            ...(input.rules === undefined ? {} : { rules: input.rules }),
            ...(input.wakePolicy === undefined ? {} : { wakePolicy: input.wakePolicy }),
            ...(input.hopBudgetPerHumanTurn === undefined
              ? {}
              : { hopBudgetPerHumanTurn: input.hopBudgetPerHumanTurn }),
          })
          .pipe(Effect.mapError(toMcpFailure));
      }

      if (input.setLetCook !== undefined) {
        const snapshot = yield* rooms.getRoom({ roomId }).pipe(Effect.mapError(toMcpFailure));
        const target = snapshot.members.find(
          (m) => m.handle.toLowerCase() === input.setLetCook!.handle.toLowerCase(),
        );
        if (target === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Member @${input.setLetCook.handle} not found in room.`,
          });
        }
        yield* rooms
          .updateMember({
            roomId,
            memberId: target.id,
            letCook: input.setLetCook.letCook,
          })
          .pipe(Effect.mapError(toMcpFailure));
      }

      if (input.addMembers !== undefined && input.addMembers.length > 0) {
        const registryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
        const providers = Option.isSome(registryOpt) ? yield* registryOpt.value.getProviders : [];
        const callerRecords = yield* threads
          .getThreadRecords(callerThreadId, [])
          .pipe(Effect.orElseSucceed(() => null));

        for (const spec of input.addMembers) {
          let selection: ModelSelection;
          if (spec.modelSelection !== undefined) {
            const provider = providers.find(
              (p) => p.instanceId === spec.modelSelection!.instanceId,
            );
            if (provider === undefined) {
              return yield* new OrchestratorMcpFailure({
                code: "provider_unavailable",
                message: `Provider instance '${spec.modelSelection.instanceId}' not found.`,
              });
            }
            selection = {
              instanceId: provider.instanceId,
              model: spec.modelSelection.model,
              ...(spec.modelSelection.options === undefined
                ? {}
                : { options: spec.modelSelection.options }),
            };
          } else if (callerRecords !== null) {
            selection = callerRecords.thread.modelSelection;
          } else {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `modelSelection is required for @${spec.handle}.`,
            });
          }

          const beforeHandles = new Set(
            (yield* store.listMembers(roomId).pipe(Effect.mapError(toMcpFailure))).map((m) =>
              m.handle.toLowerCase(),
            ),
          );
          const afterAdd = yield* rooms
            .addMember({
              roomId,
              handle: spec.handle,
              modelSelection: selection,
              role: spec.role ?? "advisor",
              ...(spec.rolePrompt === undefined ? {} : { rolePrompt: spec.rolePrompt }),
              ...(spec.groups === undefined ? {} : { groups: spec.groups }),
              writeAccess: spec.writeAccess ?? "read_only",
              letCook: false,
            })
            .pipe(Effect.mapError(toMcpFailure));

          if (spec.initialPrompt !== undefined) {
            const added = afterAdd.members.find((m) => !beforeHandles.has(m.handle.toLowerCase()));
            const targetHandle = (added?.handle ?? spec.handle) as RoomHandle;
            yield* rooms
              .postUserMessage({
                roomId,
                text: spec.initialPrompt,
                toHandles: [targetHandle],
                visibility: "room",
                deliveryGear: "normal",
              })
              .pipe(Effect.mapError(toMcpFailure));
          }
        }
      }

      if (input.removeHandle !== undefined) {
        const snapshot = yield* rooms.getRoom({ roomId }).pipe(Effect.mapError(toMcpFailure));
        const target = snapshot.members.find(
          (m) => m.handle.toLowerCase() === input.removeHandle!.toLowerCase(),
        );
        if (target === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Member @${input.removeHandle} not found in room.`,
          });
        }
        yield* rooms
          .removeMember({ roomId, memberId: target.id })
          .pipe(Effect.mapError(toMcpFailure));
      }

      if (input.stopRoom === true) {
        yield* rooms.stopRoom({ roomId }).pipe(Effect.mapError(toMcpFailure));
      }

      const finalSnapshot = yield* rooms.getRoom({ roomId }).pipe(Effect.mapError(toMcpFailure));
      return {
        roomId: finalSnapshot.room.id,
        title: finalSnapshot.room.title,
        wakePolicy: finalSnapshot.room.wakePolicy,
        hopBudgetPerHumanTurn: finalSnapshot.room.hopBudgetPerHumanTurn,
        members: finalSnapshot.members.map((m) => ({
          handle: m.handle,
          role: m.role,
          threadId: m.threadId,
          link: McpInvocationContext.threadLinkFor(threadScope, m.threadId, `@${m.handle}`),
          writeAccess: m.writeAccess,
          letCook: m.letCook,
        })),
      };
    }),
  ),

  t3_room_read: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { room, member, rooms } = yield* resolveCallerRoom("t3_room_read");
      const snapshot = yield* rooms
        .getRoom({
          roomId: room.id,
          ...(input.afterSeq === undefined ? {} : { afterSeq: input.afterSeq }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        })
        .pipe(Effect.mapError(toMcpFailure));

      const handleLower = member.handle.toLowerCase();
      const visibleEntries = snapshot.entries.filter(
        (entry) =>
          entry.visibility === "room" ||
          entry.fromHandle.toLowerCase() === handleLower ||
          entry.toHandles.some((h) => h.toLowerCase() === handleLower),
      );

      return {
        roomId: snapshot.room.id,
        title: snapshot.room.title,
        yourHandle: member.handle,
        wakePolicy: snapshot.room.wakePolicy,
        hopBudgetRemaining: Math.max(
          0,
          snapshot.room.hopBudgetPerHumanTurn - snapshot.room.hopsUsedSinceHuman,
        ),
        rules: snapshot.room.rules,
        whiteboard: snapshot.room.whiteboard,
        leadLiveDigest: snapshot.leadLiveDigest,
        members: snapshot.members.map((m) => ({
          handle: m.handle,
          role: m.role,
          groups: [...m.groups],
          threadId: m.threadId,
          writeAccess: m.writeAccess,
          letCook: m.letCook,
          status: m.status,
          activeRunSummary: m.activeRunSummary,
        })),
        entries: visibleEntries.map((e) => ({
          seq: e.seq,
          kind: e.kind,
          fromHandle: e.fromHandle,
          toHandles: [...e.toHandles],
          wokenHandles: [...e.wokenHandles],
          visibility: e.visibility,
          text: e.text,
          createdAt: e.createdAt,
        })),
        latestSeq: snapshot.latestSeq,
      };
    }),
  ),

  t3_room_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, room, rooms } = yield* resolveCallerRoom("t3_room_post");
      const result = yield* rooms
        .agentPost({
          roomId: room.id,
          callerThreadId: scope.thread.threadId,
          text: input.text,
          toHandles: input.toHandles,
          visibility: input.visibility,
          wakeMode: input.wake,
        })
        .pipe(Effect.mapError(toMcpFailure));
      return {
        seq: result.entry.seq,
        wokenHandles: [...result.wokenHandles],
        proposedHandles: [...result.proposedHandles],
        policyNote: result.policyNote,
      };
    }),
  ),

  t3_room_feed_lead: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, room, rooms } = yield* resolveCallerRoom("t3_room_feed_lead");
      const result = yield* rooms
        .agentFeedLead({
          roomId: room.id,
          callerThreadId: scope.thread.threadId,
          summary: input.summary,
          mode: input.mode,
          pinToWhiteboard: input.pinToWhiteboard,
        })
        .pipe(Effect.mapError(toMcpFailure));
      return {
        seq: result.entry.seq,
        appliedMode: result.appliedMode,
        wokenHandles: [...result.entry.wokenHandles],
        proposedHandles: [...result.entry.proposedWakeHandles],
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof RoomToolkit.tools>;

export const layer = McpToolAccess.toLayer(RoomToolkit, handlers);
