import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const roomsEnvironment = {
  list: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:rooms:list",
    tag: WS_METHODS.roomsList,
    staleTimeMs: 5_000,
    idleTtlMs: 60_000,
  }),
  forThread: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:rooms:for-thread",
    tag: WS_METHODS.roomsForThread,
    staleTimeMs: 5_000,
    idleTtlMs: 60_000,
  }),
  subscribe: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "environment-data:rooms:subscribe",
    tag: WS_METHODS.roomsSubscribe,
    idleTtlMs: 30_000,
  }),
  promoteThread: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:promote-thread",
    tag: WS_METHODS.roomsPromoteThread,
  }),
  addMember: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:add-member",
    tag: WS_METHODS.roomsAddMember,
  }),
  updateMember: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:update-member",
    tag: WS_METHODS.roomsUpdateMember,
  }),
  removeMember: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:remove-member",
    tag: WS_METHODS.roomsRemoveMember,
  }),
  updateRoom: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:update",
    tag: WS_METHODS.roomsUpdate,
  }),
  postMessage: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:post-message",
    tag: WS_METHODS.roomsPostMessage,
  }),
  feedLead: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:feed-lead",
    tag: WS_METHODS.roomsFeedLead,
  }),
  approveProposal: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:approve-proposal",
    tag: WS_METHODS.roomsApproveProposal,
  }),
  stopRoom: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:stop",
    tag: WS_METHODS.roomsStop,
  }),
  archiveRoom: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:rooms:archive",
    tag: WS_METHODS.roomsArchive,
  }),
};
