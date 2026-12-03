import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  houseOfProject,
  parseHouseFleet,
  resolveHouseLead,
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
  it("maps a project to its house and picks the owner's record", () => {
    const fleet = parseHouseFleet(fleetJson);
    expect(houseOfProject(fleet, "ERIC · Đông A Haus")).toBe("Đông A");
    expect(houseOfProject(fleet, "SISO")).toBe("SISO");
    expect(resolveHouseLead(fleet, "HALO")).toMatchObject({
      name: "HALO OWNER",
      record: "~/HALO/TASKS.md",
    });
    expect(resolveHouseLead(fleet, "Đông A")).toEqual({
      name: "Đông A",
      threadId: "eric",
      record: null,
    });
    expect(resolveHouseLead(fleet, "SISO")).toBeNull();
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
      leadThreadId: "lead",
    }).map((thread) => thread.id);
    expect(selected).toEqual(["lead", "child", "grandchild", "local"]);
  });
});
