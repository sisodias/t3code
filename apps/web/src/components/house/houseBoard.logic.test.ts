import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { FleetThread } from "../fleet/fleet.logic";
import {
  houseLeads,
  houseOfProject,
  openRecordRows,
  parseHouseFleet,
  parseTeamTable,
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
    {
      name: "HALO OWNER",
      house: "HALO",
      thread: "halo-owner",
      record: "~/HALO/TASKS.md",
      memory: ["~/HALO/BRAIN.md", "~/HALO/notes/TEAM.md"],
    },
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
    expect(houseLeads(fleet, "HALO")[0]?.team).toBe("~/HALO/notes/TEAM.md");
    expect(houseLeads(fleet, "Đông A")).toEqual([
      { name: "Đông A", threadId: "eric", record: null, team: null },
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
    expect(openRecordRows(record, { nowMs: 0, stalledLabel: "Stalled" })).toEqual({
      markdown: [
        "| # | Task | Status | Evidence |",
        "|---|---|---|---|",
        "| 2 | build | doing (next build) | |",
        "| 4 | disk | todo | |",
      ].join("\n"),
      open: 2,
      total: 4,
      stalled: 0,
    });
    expect(openRecordRows("# nothing", { nowMs: 0, stalledLabel: "Stalled" })).toBeNull();
  });

  it("marks a doing row untouched for 2 h as stalled, and leaves blocked and waiting rows alone", () => {
    const nowMs = Date.parse("2026-12-03T23:00:00Z");
    const record = [
      "| # | Task | Status | Updated |",
      "|---|---|---|---|",
      "| 1 | old work | doing | 3 Dec 20:00Z |",
      "| 2 | fresh work | doing (next build) | 03 Dec 22:30Z |",
      "| 3 | eric's move | blocked until 5 Dec 10:05Z (seat quota) | 3 Dec 10:00Z |",
      "| 4 | quote | waiting: Shaan to send quote requests | 2 Dec 09:00Z |",
      "| 5 | last year | doing | 30 Dec 12:00Z |",
      "| 6 | no time | doing | soon |",
    ].join("\n");
    expect(openRecordRows(record, { nowMs, stalledLabel: "Stalled" })).toEqual({
      markdown: [
        "| # | Task | Status | Updated | Age |",
        "|---|---|---|---|---|",
        "| 1 | old work | doing | 3 Dec 20:00Z | **Stalled 3h** |",
        "| 2 | fresh work | doing (next build) | 03 Dec 22:30Z | 30m |",
        "| 3 | eric's move | blocked until 5 Dec 10:05Z (seat quota) | 3 Dec 10:00Z | 13h |",
        "| 4 | quote | waiting: Shaan to send quote requests | 2 Dec 09:00Z | 38h |",
        "| 5 | last year | doing | 30 Dec 12:00Z | **Stalled 338d** |",
        "| 6 | no time | doing | soon | |",
      ].join("\n"),
      open: 6,
      total: 6,
      stalled: 2,
    });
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

describe("parseTeamTable", () => {
  it("reads each member's persona and domain by thread, skipping rows with no thread", () => {
    const team = parseTeamTable(
      [
        "# HALO team",
        "",
        "| Persona | Domain | Thread | Model | Record | Since |",
        "|---|---|---|---|---|---|",
        "| (lead) | HALO lead: plans and staffs the team | mcp:launch:lead | opus | ~/TASKS.md | 4 Dec |",
        "| Forge | ship: trunk green, the train | mcp:launch:forge | opus | ~/ship.md | 3 Dec |",
        "| Juno | rewrite | (not started: starts when Iris's case lands) | opus | ~/rewrite.md | planned |",
      ].join("\n"),
    );
    expect([...team]).toEqual([
      ["mcp:launch:lead", { persona: null, domain: "HALO lead: plans and staffs the team" }],
      ["mcp:launch:forge", { persona: "Forge", domain: "ship: trunk green, the train" }],
    ]);
    expect(parseTeamTable("no table here").size).toBe(0);
  });
});
