import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ProjectId } from "@t3tools/contracts";

import type { FleetThread } from "../fleet/fleet.logic";

/** SISO's fleet file, read from the server's machine. */
export const FLEET_FILE_PATH = "~/Projects/siso-os/factory/fleet.json";

export interface HouseLead {
  readonly name: string;
  readonly threadId: string | null;
  /** The lead's task record, a `~/` path on the server's machine. */
  readonly record: string | null;
}

export interface HouseFleet {
  /** Project title to house name, for projects whose title is not the house's own name. */
  readonly projectHouse: ReadonlyMap<string, string>;
  /** The standing owner thread of each house. */
  readonly ownerThreadByHouse: ReadonlyMap<string, string>;
  readonly leads: ReadonlyArray<HouseLead & { readonly house: string }>;
}

const EMPTY_HOUSE_FLEET: HouseFleet = {
  projectHouse: new Map(),
  ownerThreadByHouse: new Map(),
  leads: [],
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

/** Reads what the board needs from fleet.json, skipping anything malformed. */
export function parseHouseFleet(contents: string | null): HouseFleet {
  if (contents === null) return EMPTY_HOUSE_FLEET;
  let root: Record<string, unknown>;
  try {
    root = record(JSON.parse(contents));
  } catch {
    return EMPTY_HOUSE_FLEET;
  }
  const projectHouse = new Map<string, string>();
  for (const [title, house] of Object.entries(record(root.project_house))) {
    const name = text(house);
    if (name !== null) projectHouse.set(title, name);
  }
  const ownerThreadByHouse = new Map<string, string>();
  for (const owner of list(root.owners)) {
    const house = text(record(owner).house);
    const thread = text(record(owner).thread);
    if (house !== null && thread !== null && !ownerThreadByHouse.has(house)) {
      ownerThreadByHouse.set(house, thread);
    }
  }
  const leads = list(root.leads).flatMap((entry) => {
    const lead = record(entry);
    const house = text(lead.house);
    const name = text(lead.name);
    if (house === null || name === null) return [];
    return [{ house, name, threadId: text(lead.thread), record: text(lead.record) }];
  });
  return { projectHouse, ownerThreadByHouse, leads };
}

export const houseOfProject = (fleet: HouseFleet, projectTitle: string): string =>
  fleet.projectHouse.get(projectTitle) ?? projectTitle;

/** Every lead of the house, its standing owner first; the owner alone when no lead names it. */
export function houseLeads(fleet: HouseFleet, house: string): ReadonlyArray<HouseLead> {
  const ownerThread = fleet.ownerThreadByHouse.get(house) ?? null;
  const leads = fleet.leads
    .filter((lead) => lead.house === house)
    .toSorted(
      (left, right) =>
        Number(right.threadId === ownerThread) - Number(left.threadId === ownerThread),
    )
    .map(({ name, threadId, record }) => ({ name, threadId, record }));
  if (leads.length > 0 || ownerThread === null) return leads;
  return [{ name: house, threadId: ownerThread, record: null }];
}

/**
 * Every thread an agent of the house runs: those in the house's projects, and each lead's own
 * thread and the threads under it wherever they sit.
 */
export function selectHouseThreads(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectIds: ReadonlySet<ProjectId>;
  readonly leadThreadIds: ReadonlySet<string>;
}): ReadonlyArray<EnvironmentThreadShell> {
  const parentById = new Map(
    input.threads.map((thread) => [thread.id as string, thread.lineage.parentThreadId]),
  );
  const underLead = (thread: EnvironmentThreadShell): boolean => {
    const seen = new Set<string>();
    let current: string | null = thread.id;
    while (current !== null && !seen.has(current)) {
      if (input.leadThreadIds.has(current)) return true;
      seen.add(current);
      current = parentById.get(current) ?? null;
    }
    return false;
  };
  return input.threads.filter(
    (thread) => input.projectIds.has(thread.projectId) || underLead(thread),
  );
}

/** How far back the board reaches for agents that are no longer working. */
export const HOUSE_RECENT_MS = 24 * 60 * 60 * 1000;

/**
 * The agents worth drawing: the leads, anything under way, waiting or pinned, anything that moved
 * since `sinceMs`, and the threads above those so each still hangs under its lead.
 */
export function recentHouseThreads(
  threads: ReadonlyArray<FleetThread>,
  input: { readonly leadThreadIds: ReadonlySet<string>; readonly sinceMs: number },
): ReadonlyArray<FleetThread> {
  const byId = new Map(threads.map((thread) => [thread.threadId as string, thread]));
  const parentOf = (thread: FleetThread): FleetThread | undefined =>
    (thread.parentThreadId === null ? undefined : byId.get(thread.parentThreadId)) ??
    (thread.delegatedFrom === null ? undefined : byId.get(thread.delegatedFrom.threadId));
  const kept = new Set<string>();
  for (const thread of threads) {
    const recent =
      input.leadThreadIds.has(thread.threadId) ||
      thread.attention !== null ||
      thread.activity !== "idle" ||
      thread.pinned ||
      Date.parse(thread.updatedAt) >= input.sinceMs;
    let current: FleetThread | undefined = recent ? thread : undefined;
    while (current !== undefined && !kept.has(current.threadId)) {
      kept.add(current.threadId);
      current = parentOf(current);
    }
  }
  return threads.filter((thread) => kept.has(thread.threadId));
}

export interface OpenRecordRows {
  /** The record's first task table cut to its open rows, as Markdown. */
  readonly markdown: string;
  readonly open: number;
  readonly total: number;
}

const CLOSED_STATUS = /^(done|dropped|cancel+ed|retired|merged|shipped)\b/i;
const cells = (row: string) =>
  row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

/** The rows of a record's first table with a Status column whose status is not closed. */
export function openRecordRows(markdown: string): OpenRecordRows | null {
  const lines = markdown.split("\n");
  for (let index = 0; index + 1 < lines.length; index += 1) {
    const header = lines[index]!;
    if (!header.trim().startsWith("|") || !/^\s*\|[\s:|-]+\|?\s*$/.test(lines[index + 1]!)) {
      continue;
    }
    const status = cells(header).findIndex((cell) => cell.toLowerCase() === "status");
    if (status === -1) continue;
    const rows: Array<string> = [];
    for (let row = index + 2; row < lines.length && lines[row]!.trim().startsWith("|"); row += 1) {
      rows.push(lines[row]!);
    }
    const open = rows.filter(
      (row) => !CLOSED_STATUS.test((cells(row)[status] ?? "").replace(/^[*_~`]+/, "")),
    );
    return {
      markdown: [header, lines[index + 1]!, ...open].join("\n"),
      open: open.length,
      total: rows.length,
    };
  }
  return null;
}
