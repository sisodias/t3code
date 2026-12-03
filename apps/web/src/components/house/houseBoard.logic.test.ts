import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { FleetThread } from "../fleet/fleet.logic";
import {
  houseLeads,
  houseOfProject,
  openRecordRows,
  parseHouseFleet,
  recentHouseThreads,
  selectHouseThreads,
} from "./houseBoard.logic";

const fleetJson = JSON.stringify({
  owners: [
    { house: "HALO", thread: "halo-owner" },
    { house: "Đông A", thread: "eric" },
  ],
  project_house: { HALO: "HALO", "ERIC · Đông A Haus": "Đông A", broken: 3 },
  leads: [
    { name: "Helper lead", house: "HALO", thread: "other", record: "~/a.md" },
    { name: "HALO OWNER", house: "HALO", thread: "halo-owner", record: "~/HALO/TASKS.md" },
    { name: "no house" },
  ],
});

const shell = (id: string, projectId: string, parent: string | null = null) =>
  ({
    id,
    projectId: ProjectId.make(projectId),
    lineage: { parentThreadId: parent },
  }) as unknown as EnvironmentThreadShell;

describe("house board", () => {
  it("maps a project to its house and lists every lead, the owner first", () => {
    const fleet = parseHouseFleet(fleetJson);
    expect(houseOfProject(fleet, "ERIC · Đông A Haus")).toBe("Đông A");
    expect(houseOfProject(fleet, "SISO")).toBe("SISO");
    expect(houseLeads(fleet, "HALO").map((lead) => lead.name)).toEqual([
      "HALO OWNER",
      "Helper lead",
    ]);
    expect(houseLeads(fleet, "Đông A")).toEqual([
      { name: "Đông A", threadId: "eric", record: null },
    ]);
    expect(houseLeads(fleet, "SISO")).toEqual([]);
  });

  it("keeps a record's open rows", () => {
    const record = [
      "# Lead",
      "| Note | x |",
      "|---|---|",
      "| no status here | y |",
      "",
      "| # | Task | Status | Evidence |",
      "|---|---|---|---|",
      "| 1 | ship | done | #1 |",
      "| 2 | build | doing (next build) | |",
      "| 3 | old | **dropped 3 Dec** | |",
      "| 4 | disk | todo | |",
      "",
      "| # | Status |",
      "|---|---|",
      "| 9 | todo |",
    ].join("\n");
    expect(openRecordRows(record)).toEqual({
      markdown: [
        "| # | Task | Status | Evidence |",
        "|---|---|---|---|",
        "| 2 | build | doing (next build) | |",
        "| 4 | disk | todo | |",
      ].join("\n"),
      open: 2,
      total: 4,
    });
    expect(openRecordRows("# nothing")).toBeNull();
  });

  it("keeps recent helpers, finished ones too, and the threads above them", () => {
    const now = Date.parse("2026-12-03T22:00:00Z");
    const thread = (
      threadId: string,
      updatedAt: string,
      parentThreadId: string | null = null,
      extra: Partial<FleetThread> = {},
    ) =>
      ({
        threadId,
        updatedAt,
        parentThreadId,
        delegatedFrom: null,
        attention: null,
        activity: "idle",
        pinned: false,
        ...extra,
      }) as FleetThread;
    const kept = recentHouseThreads(
      [
        thread("lead", "2026-11-01T00:00:00Z"),
        thread("old-lane", "2026-11-20T00:00:00Z", "lead"),
        thread("finished-helper", "2026-12-03T10:00:00Z", "old-lane"),
        thread("stale-helper", "2026-12-01T10:00:00Z", "lead"),
        thread("working-helper", "2026-11-01T00:00:00Z", "lead", { activity: "working" }),
        thread("stranger", "2026-11-01T00:00:00Z"),
      ],
      { leadThreadIds: new Set(["lead"]), sinceMs: now - 24 * 60 * 60 * 1000 },
    ).map((entry) => entry.threadId);
    expect(kept).toEqual(["lead", "old-lane", "finished-helper", "working-helper"]);
  });

  it("reads a missing or broken fleet file as empty", () => {
    expect(parseHouseFleet(null).leads).toEqual([]);
    expect(parseHouseFleet("{not json").projectHouse.size).toBe(0);
  });

  it("takes the house's projects and everything under the lead wherever it sits", () => {
    const threads = [
      shell("lead", "elsewhere"),
      shell("child", "elsewhere", "lead"),
      shell("grandchild", "other", "child"),
      shell("local", "halo"),
      shell("stranger", "elsewhere"),
      shell("loop-a", "elsewhere", "loop-b"),
      shell("loop-b", "elsewhere", "loop-a"),
    ];
    const selected = selectHouseThreads({
      threads,
      projectIds: new Set([ProjectId.make("halo")]),
      leadThreadIds: new Set(["lead"]),
    }).map((thread) => thread.id);
    expect(selected).toEqual(["lead", "child", "grandchild", "local"]);
  });
});
