import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  filterSidebarV2VisibleThreads,
  hasUnseenCompletion,
  resolveSidebarRowStatus,
} from "../Sidebar.logic";

export type ProjectBoardThreadState = "working" | "waiting";

export interface ProjectBoardCard {
  readonly key: string;
  /** null is the card for every unpinned project. */
  readonly group: SidebarProjectSnapshot | null;
  /** The sidebar scope keys a click on the card selects. */
  readonly scopeKeys: readonly string[];
  readonly openCount: number;
  /** The house's lead, shown on top of its card whatever it is doing. */
  readonly lead: {
    readonly thread: EnvironmentThreadShell;
    readonly state: ProjectBoardThreadState | null;
  } | null;
  readonly threads: ReadonlyArray<{
    readonly thread: EnvironmentThreadShell;
    readonly state: ProjectBoardThreadState;
  }>;
}

export const OTHER_PROJECTS_CARD_KEY = "project-board:other";

/** Working means an agent is running; waiting means it is waiting on you. */
function projectBoardThreadState(thread: EnvironmentThreadShell): ProjectBoardThreadState | null {
  const status = resolveSidebarRowStatus(thread);
  if (status === "working" || status === "preparing") return "working";
  if (
    status === "approval" ||
    status === "input" ||
    status === "request" ||
    status === "limited" ||
    status === "failed"
  ) {
    return "waiting";
  }
  if (status === "ready" && hasUnseenCompletion(thread)) return "waiting";
  return null;
}

/**
 * One card per pinned project, then one for the rest. Each lists its open threads that are
 * working or waiting on you, waiting first. Settled, snoozed and helper threads stay out.
 */
export function buildProjectBoardCards(input: {
  readonly groups: readonly SidebarProjectSnapshot[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  /** The lead thread of a pinned project's house, if it has one. */
  readonly leadThreadIdOf?: (group: SidebarProjectSnapshot) => string | null;
  readonly now?: string;
}): ProjectBoardCard[] {
  const now = input.now ?? new Date().toISOString();
  const open = filterSidebarV2VisibleThreads(
    input.threads,
    null,
    input.delegatedUnderParent,
  ).filter((thread) => thread.settledOverride !== "settled" && !effectiveSnoozed(thread, { now }));
  const pinned = input.groups.filter((group) => group.pinned);
  const others = input.groups.filter((group) => !group.pinned);
  const cardFor = (
    key: string,
    group: SidebarProjectSnapshot | null,
    members: readonly SidebarProjectSnapshot[],
  ): ProjectBoardCard => {
    const memberKeys = new Set(
      members.flatMap((member) =>
        member.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`),
      ),
    );
    const leadId = group === null ? null : (input.leadThreadIdOf?.(group) ?? null);
    const leadThread =
      group === null || leadId === null
        ? undefined
        : input.threads.find(
            (thread) =>
              thread.id === leadId &&
              thread.environmentId === group.environmentId &&
              thread.archivedAt === null,
          );
    const threads = open.filter((thread) =>
      memberKeys.has(`${thread.environmentId}:${thread.projectId}`),
    );
    const listed = threads.flatMap((thread) => {
      if (thread === leadThread) return [];
      const state = projectBoardThreadState(thread);
      return state === null ? [] : [{ thread, state }];
    });
    return {
      key,
      group,
      scopeKeys: members.map((member) => member.projectKey),
      openCount: threads.length,
      lead:
        leadThread === undefined
          ? null
          : { thread: leadThread, state: projectBoardThreadState(leadThread) },
      threads: [
        ...listed.filter((entry) => entry.state === "waiting"),
        ...listed.filter((entry) => entry.state === "working"),
      ],
    };
  };
  const cards = pinned.map((group) => cardFor(group.projectKey, group, [group]));
  const rest = cardFor(OTHER_PROJECTS_CARD_KEY, null, others);
  return others.length === 0 ? cards : [...cards, rest];
}
