import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { makeThreadFixture } from "../../test-fixtures";
import {
  buildProjectBoardCards,
  OTHER_PROJECTS_CARD_KEY,
  projectBoardTopThreads,
} from "./projectBoard.logic";

const environmentId = EnvironmentId.make("environment-local");
const running = {
  status: "running" as const,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: null,
  updatedAt: "2026-12-03T10:00:00.000Z",
};

function group(id: string, pinned: boolean): SidebarProjectSnapshot {
  const projectId = ProjectId.make(id);
  return {
    id: projectId,
    environmentId,
    projectKey: `group:${id}`,
    displayName: id.toUpperCase(),
    pinned,
    archived: false,
    memberProjectRefs: [{ environmentId, projectId }],
  } as unknown as SidebarProjectSnapshot;
}

function thread(id: string, projectId: string, overrides: Record<string, unknown> = {}) {
  return makeThreadFixture({
    id: ThreadId.make(id),
    environmentId,
    projectId: ProjectId.make(projectId),
    title: id,
    ...overrides,
  });
}

describe("buildProjectBoardCards", () => {
  it("gives each pinned project a card and folds the rest into one, waiting first", () => {
    const cards = buildProjectBoardCards({
      groups: [group("halo", true), group("eric", true), group("misc", false), group("t3", false)],
      threads: [
        thread("halo-working", "halo", { runtime: running }),
        thread("halo-asks", "halo", { hasPendingUserInput: true }),
        thread("halo-idle", "halo"),
        thread("halo-settled", "halo", { runtime: running, settledOverride: "settled" }),
        thread("halo-archived", "halo", {
          runtime: running,
          archivedAt: "2026-12-03T10:00:00.000Z",
        }),
        thread("misc-working", "misc", { runtime: running }),
        thread("t3-approval", "t3", { hasPendingApprovals: true }),
      ],
      delegatedUnderParent: new Set(),
      now: "2026-12-03T12:00:00.000Z",
    });

    expect(
      cards.map((card) => ({
        key: card.key,
        scopeKeys: card.scopeKeys,
        openCount: card.openCount,
        threads: card.threads.map((entry) => `${entry.thread.title}:${entry.state}`),
      })),
    ).toEqual([
      {
        key: "group:halo",
        scopeKeys: ["group:halo"],
        openCount: 3,
        threads: ["halo-asks:waiting", "halo-working:working"],
      },
      { key: "group:eric", scopeKeys: ["group:eric"], openCount: 0, threads: [] },
      {
        key: OTHER_PROJECTS_CARD_KEY,
        scopeKeys: ["group:misc", "group:t3"],
        openCount: 2,
        threads: ["t3-approval:waiting", "misc-working:working"],
      },
    ]);
  });

  it("has no rest card when every project is pinned", () => {
    const cards = buildProjectBoardCards({
      groups: [group("siso", true)],
      threads: [],
      delegatedUnderParent: new Set(),
      now: "2026-12-03T12:00:00.000Z",
    });
    expect(cards.map((card) => card.key)).toEqual(["group:siso"]);
  });
});

describe("projectBoardTopThreads", () => {
  it("puts pinned threads of no project above the cards, and only there", () => {
    const scratch = { ...group("scratch", false), isScratch: true } as SidebarProjectSnapshot;
    const groups = [scratch, group("siso", true), group("t3", false)];
    const threads = [
      thread("agent-zero", "scratch", { pinnedAt: "2026-11-28T16:16:15.267Z", runtime: running }),
      thread("loose-chat", "scratch", { runtime: running }),
      thread("t3-owner", "t3", { pinnedAt: "2026-12-03T20:11:57.523Z", runtime: running }),
      thread("siso-owner", "siso", { pinnedAt: "2026-12-03T20:11:56.948Z" }),
    ];
    const top = projectBoardTopThreads({ groups, threads });
    expect(top.map((entry) => entry.thread.id)).toEqual(["agent-zero"]);
    const cards = buildProjectBoardCards({ groups, threads, delegatedUnderParent: new Set() });
    expect(cards.flatMap((card) => card.threads.map((entry) => entry.thread.id))).toEqual([
      "loose-chat",
      "t3-owner",
    ]);
  });
});
